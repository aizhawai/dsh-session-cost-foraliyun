# dsh-session-cost-foraliyun

**在 DSH 输入框下方实时显示这条会话花了多少钱——主会话和每个子 agent 分开算，价目按阿里云百炼按量计费、可以自己改。**

![费用面板：主会话与子 agent 分开显示](docs/preview.png)

```text
plugin_manager install_bundle  target=github:aizhawai/dsh-session-cost-foraliyun
```

阿里云百炼（Model Studio）的按量计费账单通常要等小时级到 T+1，而且只有账户级汇总，不会告诉你"这次会话、这个子 agent 花了多少"。这个插件按会话粒度、按**结算分钟**实时估算：峰谷自动分段、缓存命中与未命中分开计价、多模型分行，子 agent 的花费也能拆出来。为什么用它、独特优势、每个数字怎么看、怎么配价目 → **[docs/WHY.md](docs/WHY.md)**。

## 功能

- 在输入框下方的状态栏（插件自带的 activity / usage 徽标旁）显示硬币图标 + `¥金额`；会话还没有计费记录时显示 `¥—`，仍可点开先配价目。
- 点按钮打开面板：`本会话费用` 与总金额，峰时 / 谷时两行（本会话有 token 落在峰时的时候才出现）或统一价，缓存命中 / 未命中输入 / 输出的 token 合计，以及**按模型的明细**（一个会话切了多个模型时分行显示，费用从高到低）。
- 面板里的「配置价目」进入可视化编辑：每个模型的显示名、匹配规则、单价、峰谷开关、节假日开关，以及全局的时区偏移。
- 价目存在本浏览器的 `localStorage`（键 `dsh.session-cost.card.v2`），并同步一份到 profile 的 `session-cost.card.json`；保存后立即重算，不需要重新折叠日志或重启会话；「恢复默认」丢掉本地价目，回到插件行配置给的默认值。
- 按每条请求的**结算时刻**（`assistant/message` / `assistant/attempt` 事件的时间）判定峰谷；同一步骤的流式样本会被最终结算替换，重试的尝试单独计费。
- 本条会话下面有子 agent 时，面板顶部把两笔钱**分开列**：`费用合计`（含子 agent）、`主会话`、`子 agent（n）`，下面才是主会话按模型的明细和每个子 agent 各自的费用。没有子 agent 时面板跟以前一样，头部显示 `本会话费用`。

## 安装

DSH 插件包（bundle）：

**1. GitHub 直装**

在 DSH 会话里对 agent 说「安装 github:aizhawai/dsh-session-cost-foraliyun」，或调用 `plugin_manager` 的 `install_bundle`，target 填 `github:aizhawai/dsh-session-cost-foraliyun`。

**2. Release 附件**

下载 Release 里的 `.tgz`，把绝对路径发给 agent 安装。

**3. 目录安装**

克隆仓库后在 **插件 → 添加插件** 选择仓库目录。

装完刷新一次页面。卸载在 **插件** 页面关闭或移除。

## 使用

1. 点状态栏的 `¥金额`。
2. 面板显示本会话汇总、token 合计与按模型的明细；没匹配到价目的模型这一行显示「无价目」，徽标金额后面也会多一个「—」。
3. 有子 agent 时，面板头部是「费用合计」，紧跟着两行 `主会话` 与 `子 agent（n）`，把两笔钱分开；再往下是主会话的峰谷 / token / 按模型明细，以及「子 agent 明细」里每个子会话自己的费用（层级用缩进，运行中会标注）。这块只在面板打开时刷新（运行中的子 agent 每 6 秒更新一次）。
4. 点「配置价目」后可以：
   - 改每个模型的 `显示名` 和 `模型匹配`（模型匹配是模型 id 的大小写不敏感子串，例如 `flash` 匹配 `deepseek-v4.1-flash-1017`；先匹配到的条目生效）；
   - 开关 `峰谷计价`：打开时，`高峰时段` 和 `高峰价` / `谷时价` 两组数字直接显示在这个开关下方；关掉后该模型全天一个价，只留一组 `单价`，汇总里记为「统一价」；
   - 开关 `节假日按谷价`：打开时，星期几的方格（日 一 二 三 四 五 六）直接显示在这个开关下方，选中的星期几全天按谷价；默认选的是 六 和 日；
   - 改每个模型的 `高峰时段`（`HH:MM-HH:MM`，可以逗号分隔写多段，本地时间、起点含、终点不含）；
   - 编辑高峰价 / 谷时价（或统一价）的 命中、未命中、输出（元 / 百万 tokens）；
   - 添加或删除模型；
   - 改全局的 `时区偏移（分钟）`，480 就是北京时间。
5. 点「保存」写入本浏览器并立即生效；「取消」放弃这次修改；「恢复默认」回到默认价目。

## 计价

费用 = Σ(每种 token 数 × 对应时段单价) ÷ 1,000,000。

输入 token 分两部分：缓存命中（`cacheReadTokens`）和未命中（`inputTokens` + `cacheWriteTokens`，缓存写入按未命中输入计），输出是 `outputTokens`。

默认价目 `aliyun-payg`（阿里云百炼按量付费）：币种 CNY，时区偏移 480 分钟（北京时间），每天 08:00–22:00 为高峰，其余时段为谷时价（高峰价一半），周六、周日全天按谷价；高峰价为缓存命中输入 0.04、未命中输入 2、输出 8（元 / 百万 tokens），谷时价为 0.02 / 1 / 4。

## 默认价目（部署级）

插件行的 `config` 只提供**默认值**；某个浏览器在面板里保存过价目之后，用自己的那份。默认值等价于下面这段（可以写在 profile 的 `cordis.patch.yml` 里）：

```yaml
- id: session-cost
  name: 'dsh-session-cost-foraliyun'
  config:
    currency: CNY
    utcOffsetMinutes: 480
    peakWindows: ['08:00-22:00']   # 没单独设 peakWindows 的模型用这个
    holidays: [0, 6]               # 0 = 周日；没单独设 holidays 的模型用这个
    models:
      - match: flash
        label: DeepSeek Flash
        peakEnabled: true
        peakWindows: ['08:00-22:00']
        holidayEnabled: true
        holidays: [0, 6]
        cacheHit: { peak: 0.04, offPeak: 0.02 }
        cacheMiss: { peak: 2, offPeak: 1 }
        output: { peak: 8, offPeak: 4 }
```

## 实现

- Host 端注册 `sessionCost` 会话投影，只把**每个模型、每一分钟**的 token 桶从会话日志里折叠出来（`assistant/message` / `assistant/attempt` 的用量，按结算时刻入桶），不做计价，因此投影里没有和时段相关的状态，改价目不需要重新折叠。
- Client 端持有可编辑的价目，把 token 桶按当前时段规则换算成钱，所以改价目 / 开关是纯前端重算，历史会话立即跟着变。
- 子 agent 的花费走 Host 的另一条只读路由 `GET /api/session-cost/children?session=<会话 id>`：用 `ctx.sessionQuery.traceSession` 顺着会话血缘找出所有 `origin: 'subagent'` 的后代（会话结束也能查到），再用 `ctx.sessionQuery.observeSession` 读出**每个子会话自己的** `sessionCost` token 桶；子 agent 目录（`ctx.subagents.listDescendants`）只用来补充名字和运行状态。Host 依然不报价，Client 用同一份价目给这些桶计价并相加。
- 两条路由都在 `ctx.inject(['webServer'], …)` 里注册。**不要**写成 `ctx.get('webServer')` 判空：载体是后挂的，判空会在某些启动顺序下把两条路由静默丢掉（1.1.0 就这么丢过一次，表现是 `/api/session-cost/*` 全部 401、面板里没有子 agent 区）。
- 折叠时会跳过**种子前缀**（`init` 收到的 `inheritedEventCount`）：fork 出来的会话会把祖先事件复制进自己的日志，那些 token 已经在祖先会话里计过一次，再算一遍就是重复计费。投影的 `stateVersion` 因此升到 8。
- 价目存在浏览器 `localStorage`，并同步一份到 profile 的 `session-cost.card.json`（不进 DSH 设置页）；插件行 `config` 只负责给所有人同一套默认值。

## 已知限制

- 峰谷按结算时刻判定：跨越 08:00 / 22:00 的一次请求整体归入其结算时刻所在的那一段。
- 子 agent 只统计 `origin: 'subagent'` 的后代会话；用户手动 fork 出来的普通会话算独立会话，不计入这棵树。
- 子 agent 明细最多列 40 条，按血缘先序排列，嵌套层级用缩进表示。
- 子 agent 明细依赖 Host 的 `sessionQuery`；该服务不可用时这块整体不显示（本会话自己的费用照常显示，不报错）。
- 面板关闭时不会查询子 agent，打开后每 6 秒刷新一次；子 agent 刚结束的那一刻最多有 6 秒延迟。
- 价目存在浏览器 `localStorage`，同时写一份到 profile 的 `session-cost.card.json`（通过 `/api/session-cost/card`），所以同机换浏览器是同一套价；换机器会回到插件行 `config` 的默认值。
- 价目由使用者维护，不保证与真实账单一致。

## 文档

- [docs/WHY.md](docs/WHY.md) —— 特点与独特优势、每个数字怎么看、怎么配价目、常见问题
- [docs/SUBAGENT-COST.md](docs/SUBAGENT-COST.md) —— 子 agent 花费的实现与踩坑记录（含重复计费实测）
- [docs/DETAIL.zh.md](docs/DETAIL.zh.md) / [docs/DETAIL.md](docs/DETAIL.md) —— 插件页的详情简介

## 开发

```sh
node test/fold.mjs      # Host 折叠：分钟桶、样本替换、重试、默认价目
node test/pricing.mjs   # Client 计价引擎：峰谷、开关、节假日、多模型
node test/subagent.mjs  # 子 agent：种子前缀不重复计费、血缘发现、汇总相加
pnpm pack --pack-destination dist
```

## License

MIT

---

An English summary: a DSH bundle that adds a session-cost pill under the composer, next to the activity and usage pills. The Host folds billed usage from the session log into per-model token buckets stamped with their settlement minute and computes no money; the Client prices those buckets with an editable rate card (per-model match, peak-pricing and holidays-off-peak switches, windows, rates, plus the UTC offset) stored in `localStorage` and mirrored into the profile's `session-cost.card.json`, so configuration is visual and takes effect immediately. When the session has sub-agents, the panel also lists what each child session billed — discovered through the Host's session lineage and read from each child's own `sessionCost` buckets — and ends with a total that includes them; a seeded fork's inherited prefix is never billed twice.