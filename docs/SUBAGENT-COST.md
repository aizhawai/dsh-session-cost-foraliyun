# 子 agent 花费能不能汇总进来

调研时间：2026-12-03 22:00（谷价时段）。改动先在独立分支 `feat/subagent-cost` 上做，确认后合并进 `main`。

## 结论

**能做，而且不是"重复算一遍"，是真加总。** 子 agent 跑在独立会话里，它自己的 token 只写自己的日志，父会话的日志里只有一条"我派了个子 agent"的目录事件（`subagent/catalog`），没有子 agent 的 `assistant/message`。所以父会话的费用里**不含**子 agent 的钱，把子 agent 的钱加上去是对的。

**但有一个必须一起修的重复计费**：被 fork / seed 出来的会话会把祖先事件复制进自己的日志，现有折叠会把这些祖先 token 再算一遍。实测这个坑已经发生了（见下），所以本次顺手修掉，`sessionCost` 投影的 `stateVersion` 从 7 升到 8。

改动落在特殊分支上，计费逻辑（峰谷、节假日、按分钟桶、价目编辑）一行没动，只是多了一个展示区和一个只读路由。

## 关键事实（都在运行中的安装里查证，不是凭记忆）

| 事实 | 依据 |
| --- | --- |
| 父会话日志里只有子 agent 的目录事件，没有子 agent 的用量 | `app.asar/dsh/node_modules/@deepseek-ai/dsh-subagent/lib/index.js:934-943`：`establishCatalogChild` 往父会话 append 的只有 `{childId, childCreatedAt, mode, label, name}`；`:910-926` 的 `subagentCatalog` 投影也只折叠这些 |
| 子 agent 的会话头带 `parentSession`、`origin: 'subagent'`、`delegationDepth`、`isSeeded` | `SessionHeader` 声明（`dsh-session-query` 的 referencedTypes，来自 Inspect `Service` 的契约） |
| 能顺着血缘拿到全部后代（含已结束的会话） | `ctx.sessionQuery.traceSession(sessionId)` → `SessionLineageTrace { target, ancestors, descendants }`；`dsh-session-query/lib/index.js:1100-1112` 附近的 `observeSession/inspectSession` 均"live-preferred"，冷会话不 attach 也不 resume |
| 能读任意会话的投影值 | `ctx.sessionQuery.observeSession(id, { projectionMode: 'all' })` → `Revision.projections: ProjectionSnapshot`（`dsh-session-query/lib/index.js:370-372, 486-511`） |
| `snapshot` 给的是**视图**（就是 Client 拿到的那个形状），不是内部 state | `dsh-session-projection/lib/index.js:232-246`（`values[key] = this.viewCell(...)`）、`:584-589`（`wire.viewSchema.parse(wire.view(cell.state))`） |
| 折叠会把**全部事件**喂给 `apply`，包括 seed 继承的前缀；投影得自己按 `inheritedEventCount` 跳过 | `dsh-session-projection/lib/index.js:504-521`（`buildCell` 用 `session.snapshotEvents()` 全量）；官方 `subagentCatalog` 就是这么做的：`dsh-subagent/lib/index.js:915` `if (event.seq < state.inheritedEventCount) return state` |
| Client 侧拿得到本会话 id | `conversation.composer.dock` 的标准 props 里有 `sessionId: SessionId`、`useProjection`、`useSession` 等（Inspect `Slots` 的 catalog） |

## 重复计费：实测数据

用本机真实日志（解 zstd，按 `inheritedEventCount` 折叠后按 `aliyun-payg` 价目计费）：

| 会话 | 类型 | 事件 | 计费样本 | 本会话自身费用 |
| --- | --- | --- | --- | --- |
| 父会话 | 根（当次会话） | 2588 | 410 | **¥8.3642** |
| `agent-1` | 子 agent | 42 | 4 | ¥0.0713 |
| `agent-2` | 子 agent | 102 | 12 | ¥0.2003 |
| `agent-3` | 子 agent | 70 | 8 | ¥0.3470 |
| `agent-fork` | 子 agent 的 fork（`inheritedEventCount = 964`） | 967 | 147 | **¥0.0000**（自己的尾巴只有 3 个事件） |

- 三者相加 = **¥0.6186**，整棵树合计 **¥8.9828**。父会话的 ¥8.36 里确实不含这三笔，加总是对的。
- 最后那一行是坑：这个 fork 会话的日志是父会话前 964 个事件的副本，**不清零就要多报 ¥2.0367**。而且现网缓存里（`~/.dsh/storages/session_projcache`）这个会话记的正是 `cost: 2.0367192399999994` —— 也就是说现在装着的 1.1.0 正在重复计费。本次的 `floor` 修好后它是 ¥0。

## 方案对比

| 方案 | 数据流 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. 在投影里直接聚合子会话 | 投影只能看到自己会话的事件 | 根本拿不到子会话事件 | 不可行 |
| B. **Host 只读路由 + Client 计价** | `GET /api/session-cost/children?session=<id>` → 血缘找后代 → 逐个 `observeSession` 读 `sessionCost` 视图 → 返回原始分钟桶；Client 用同一份价目计价并相加 | 面板打开时每 6 秒一次；每个子会话一次投影折叠（纯内存，忽略绝大多数事件） | **采纳** |
| C. Client 自己 `ctx.sessions.retain(childId)` 读投影 | 每个子会话都要在前端 retain 并打开历史 | 前端内存与打开成本随子会话数线性增长，且 **子会话 id 仍要 Host 给** | 更重，收益小，否 |
| D. 扩展现有 `/api/session-cost/card` | 混读写语义 | 路由职责混乱 | 否 |

## 已实现（`feat/subagent-cost`）

**Host（`index.js`）**

- 新增只读 handler 路由 `CHILDREN_ROUTE = '/api/session-cost/children'`：GET/HEAD，`?session=<id>`，其它方法 405；参数缺失 400；`cache-control: no-store`；最多 40 条子会话。
- `collectChildren(ctx, rootId, card)`：
  1. `ctx.sessionQuery.traceSession(rootId)` 取血缘 → `flattenDescendants` 只保留 `header.origin === 'subagent'` 的后代（普通 fork 不算），带上 `depth`/`parentId`；
  2. 每个后代 `ctx.sessionQuery.observeSession(id, { projectionMode: 'all' })` → `values.sessionCost`，取其中的 `models` 分钟桶，读完 `Symbol.dispose` 释放租约；
  3. `ctx.subagents.listDescendants` 只做**可选补充**：给名字（`path` 末段 / `name` / `label`）和 `running` 状态；拿不到就退回会话标题或短 id；
  4. 单个子会话读失败只跳过那一行；`sessionQuery` 缺失时返回 `{ children: [], reason: 'session-query-unavailable' }`（200，Client 直接隐藏该区域）。
- 抽出 `usageView(state, card)`，让本会话投影和子会话载荷走**同一段**形状转换 —— Host 依然不报价。
- 折叠加 `floor`：`init(header, inheritedEventCount)` 记下种子前缀长度，`apply` 跳过 `event.seq < floor` 的事件；`stateVersion: 8`。

**Client（`client.js`）**

- 新增 `fetchChildren(sessionId)`（失败/401/非 200 一律当作"没有子 agent"）、`sameChildren`（避免无变化的轮询触发重渲染）、`summarizeTree(payload, children, card)`（父视图 + 每个子会话一行 + `childCost` + `grandTotal`，纯函数，可在 node 里测）。
- 面板打开时才请求，并且每 6 秒刷新一次；关闭即停。
- `Summary` 把两笔钱分开：头部在**有子 agent** 时显示「费用合计」（= 主会话 + 子 agent），紧接两行 `主会话 ¥…` / `子 agent（n）¥…`；再往下是主会话的峰谷、token、`主会话 · 按模型`，最后是「子 agent 明细」逐行（层级 `paddingLeft: (depth-1) * 12px`，运行中标注，无价目显示「无价目」）。没有子 agent 时头部仍是「本会话费用」，版面跟以前一致。
- 视觉沿用现有规范：面板 `--dsw-alias-bg-layer-1`、0.5px `--dsw-alias-border-l1` 分隔、无描边、数字 `tabular-nums`。

**测试**：`test/subagent.mjs` 新增 48 项检查（种子前缀、血缘发现、普通 fork 排除、目录补充与降级、单个子会话损坏隔离、`ctx.inject` 等待载体再注册路由、GET/400/405、整棵树的计价与相加）；`test/fold.mjs` 24 项、`test/pricing.mjs` 29 项全绿，`node test/*.mjs` 三个 `ALL PASS`。

## 重启后踩到的坑：路由静默丢失（已修）

第一次真正重启后，面板里看不到子 agent 区，而且连昨天的 `GET /api/session-cost/card` 也变成 401 了 —— 说明**两条路由都没注册**。

原因：两条路由写成了

```js
const webServer = ctx.get('webServer')
if (webServer !== undefined) { register(...) }
```

`webServer` 是后挂的载体。昨天那次启动它先就绪，所以注册成功；这次启动它比插件行晚，`get` 拿到 `undefined`，两条路由就被**静默跳过**整个 boot（没有报错、没有日志）。判定依据：`/api/*` 未匹配的路径由 API 网关回 401（`dsh-api-gateway/lib/index.js:697`），而 `webServer` 的匹配顺序是 exact → 最长前缀 → fallback（`dsh-host-webserver/lib/index.js:432,580-585`），所以 401 只可能意味着 exact 路由不存在。

修法：改用注入式子插件，等载体就绪再注册（DSH 自己的 `dsh-api-remote-access:157`、`dsh-client-connection:1035` 都是这么写的）：

```js
ctx.inject(['webServer'], (scope) => {
  scope.effect(() => scope.webServer.register({ kind: 'exact', path: CARD_ROUTE, handler: cardHandler() }))
  scope.effect(() => scope.webServer.register({ kind: 'exact', path: CHILDREN_ROUTE, handler: childrenHandler(ctx, card) }))
})
```

不需要再重启：`plugin_manager set_plugin include:session-cost enabled=false` 再 `enabled=true` 会重载这个条目并重新导入模块，路由立刻回来（本次就是这样验证的）。

## 验证结果（在线）

- `GET /api/session-cost/card` → 200 `{"card":null}`
- `GET /api/session-cost/children?session=<会话 id>` → 200，返回 3 个子会话（`ux-review` / `docs-writer` / `code-reviewer`），各自带分钟桶
- 用同一份价目算出来的面板数字：**主会话 ¥10.2759 ｜ 子 agent ¥0.6186 ｜ 合计 ¥10.8945**
- 那个 fork 出来的子会话（`inheritedEventCount = 964`）自身计费为 ¥0，Host 按"没有计费行"直接不列 —— 不会再冒出 ¥2.0367 的幻影
- 三套测试：fold 24 项、pricing 29 项、subagent 48 项，全绿

## 还需要人确认的

1. 刷新一次页面（F5）拿到新的 Client 代码，点 `¥金额` 看顶部是否是「费用合计 + 主会话 + 子 agent（3）」三行。
2. 确认数字是否与上面三个数一致（会话在长大，数值会跟着涨）。
3. 确认没有子 agent 的会话版面跟以前一样（头部还是「本会话费用」）。

## 回滚（一行）

```
plugin_manager: remove_bundle target=dsh-session-cost-foraliyun → install_bundle target=<插件仓库目录>
```

（即：先移除插件，再按仓库目录安装回上一个版本，然后重启 DSH。）