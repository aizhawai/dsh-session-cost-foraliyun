# dsh-session-cost-foraliyun

DeepSeek Harness 的会话费用插件。输入框下方会显示当前会话的合计费用，包含主会话和它下面的子 agent。默认按阿里云百炼 DeepSeek 按量计费价目估算，也可以在面板里改成自己的价格。

![状态栏显示合计费用，面板列出主会话与子 agent 的花费和占比](docs/preview.png)

## 显示说明

状态栏正常只显示一个四位小数的金额，比如 `¥10.8945`。它已经包含主会话和所有子 agent，不点开也是完整的；没有子 agent 时就是主会话自己的费用。

点开面板后可以看到：

- 费用合计，以及主会话、子 agent 各占多少，下面有一条占比条；
- 每个子 agent 的费用，嵌套层级用缩进表示，运行中的会标出来；
- 主会话的峰时、谷时（或统一价）费用；
- 主会话的缓存命中、未命中输入、输出 token 数，三列对齐；
- 主会话按模型拆分的费用，从高到低排列；
- 「配置价目」入口。

金额统一保留四位小数（0.0001 元）。合计由已经取整的显示值相加，所以面板里的主会话加子 agent 等于合计，子 agent 各行的和也等于子 agent 小计。

有些情况下合计并不完整，状态栏和面板标题会用符号标出来：

- `¥10.8945+`：还有费用没算进去，比如子 agent 没配到价目、某个子会话读取失败，或者子会话数量超过 40 条的上限。面板顶部会写明原因。
- `¥10.8945…`：最近一次刷新失败，显示的是上次成功汇总的金额，后台会继续重试。
- `¥10.2759+`：从一开始就没读到子 agent，只能先给出主会话的下界。
- `…`：第一次汇总还没完成。

## 安装

需要 DSH 0.2.2-rc.5 或更高版本。

在 DSH 会话里让 agent 安装：

```text
plugin_manager install_bundle  target=github:aizhawai/dsh-session-cost-foraliyun
```

也可以下载 Release 里的 `.tgz` 作为本地插件安装，或者在「插件 → 添加插件」里选择克隆下来的仓库目录。

安装后刷新一次页面。卸载在插件页面关闭或移除即可。

## 计价方式

每条请求按结算时刻归入所在的分钟，再按那一分钟的价格计费：

```text
费用 = (缓存命中 token × 命中价 + 未命中 token × 未命中价 + 输出 token × 输出价) ÷ 1,000,000
```

缓存命中取 `cacheReadTokens`；未命中输入取 `inputTokens + cacheWriteTokens`，缓存写入按未命中价计；输出取 `outputTokens`。

同一步骤的流式样本会被最终结算替换，不会重复相加；重试的请求会重新计费。

默认价目 `aliyun-payg` 对应阿里云百炼按量付费：

| 时段 | 缓存命中 | 未命中输入 | 输出 |
| --- | ---: | ---: | ---: |
| 高峰（北京时间 08:00–22:00） | 0.04 | 2 | 8 |
| 谷时（其余时间） | 0.02 | 1 | 4 |

单位是元 / 百万 tokens。时区偏移为 480 分钟；周六、周日全天按谷价。是否高峰以请求结算时间为准，跨过 22:00 的长请求不会拆开算。

## 修改价目

点状态栏的金额，再点面板右下角的「配置价目」。每个模型可以单独设置：

- 显示名，以及模型匹配规则。匹配规则是模型 id 的大小写不敏感子串，例如 `flash` 可以匹配 `deepseek-v4.1-flash-1214`；多个条目按顺序匹配，先用先匹配到的。
- 是否启用峰谷计价。关闭后全天一个统一价，只填一组单价。
- 高峰时段，格式为 `HH:MM-HH:MM`，多段用逗号分隔。起点包含、终点不包含，支持 `22:00-06:00` 这种跨零点的写法。
- 高峰价和谷时价各自的命中、未命中、输出单价。
- 节假日是否按谷价。打开后可以用星期按钮选择哪些天全天按谷价，默认周六、周日。
- 全局的时区偏移，单位是分钟，480 就是北京时间。

价目保存在浏览器的 `localStorage`（键 `dsh.session-cost.card.v2`），同时写入当前 profile 的 `session-cost.card.json`。同一台机器换一个浏览器打开会读到同一份价目。保存后立即按新价重算当前会话，历史请求也会跟着变。点「恢复默认」会清除本地保存的价目，回到插件配置里的默认值。

## 部署级默认价目

插件行的 `config` 只决定新浏览器的默认价目。用户自己保存过价目后，以用户保存的为准。默认值等价于下面这段：

```yaml
- id: session-cost
  name: 'dsh-session-cost-foraliyun'
  config:
    currency: CNY
    utcOffsetMinutes: 480
    peakWindows: ['08:00-22:00']
    holidays: [0, 6]               # 0 = 周日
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

换别的模型时复制一条 `models`，把 `match` 写成模型 id 里比较稳定的一段即可。

## 子 agent 费用从哪里来

子 agent 跑在独立的会话里，用量写在子会话自己的日志里，父会话日志里只有一条子 agent 的目录记录。因此父会话的费用本身不含子 agent，需要把每个子会话自己的费用读出来再加总。

Host 通过只读接口 `GET /api/session-cost/children?session=<会话 id>` 读取这棵会话树：沿会话血缘找出所有子 agent 后代，逐个读取它们各自的 `sessionCost` 用量桶，再由前端按同一份价目计价。界面最多列出 40 条子会话。只统计由 subagent 机制创建的会话，普通 fork 出来的独立会话不计入。

子 agent 的数据在状态栏挂载期间一直刷新：面板打开或有子 agent 运行时每 6 秒一次，关闭且全部结束后降到 15 秒一次；页面不可见时暂停，重新可见或窗口重新获得焦点时立即刷新。

## 注意事项

这里的金额是按价目表做的本地估算，不是阿里云账单。实际账单还受优惠、免费额度、缓存计费规则和最小计费单位等影响，最终以阿里云账单为准。

- 峰谷按请求结算时刻判断。一次请求如果在 22:00 前后完成，整笔会归到结算时刻所在的时段，不拆分。
- 没有匹配到价目的模型会显示「无价目」，它的费用不会计入合计，金额后面会多一个 `+`。在「配置价目」里补一条规则后即可计入。
- 只统计会话头里 `origin: 'subagent'` 的后代；普通的手动 fork 算独立会话，不计入当前会话的费用。子会话自己 fork 出来的后代也只看新增用量，继承来的历史不会重复计费。
- 子 agent 刚启动或刚结束的那一下，状态栏最多有一轮刷新间隔的延迟；面板打开时会立即再拉一次。
- 所有数据都留在本机。插件只读取本机会话日志和本机价目文件，接口都在本机 DSH 的 GUI 进程里，不联网也不上传内容。

实现细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## English

Session Cost adds a small cost button under the DSH composer. In its normal state it shows a single four-decimal amount: the cost of the main session plus every sub-agent in its tree, calculated with an editable peak / off-peak rate card. The default card follows Aliyun Model Studio pay-as-you-go pricing for DeepSeek.

Opening the panel shows the main-session / sub-agent split, each child session's own cost, the main session's peak and off-peak totals, token counts, and a per-model breakdown. Rates can be edited in the panel and are stored locally. The plugin reads local session logs only; nothing is uploaded.

## License

MIT
