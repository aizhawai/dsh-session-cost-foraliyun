# dsh-session-cost-foraliyun

给 DeepSeek Harness（DSH）输入框下方的状态栏加一个**费用按钮**：点开可以看本会话花了多少钱、每个模型各花多少，并能在面板里**可视化配置**价目、峰谷时段、节假日开关。

默认价目适配**阿里云百炼按量付费**的 DeepSeek 模型；每个模型都可以单独开关「峰谷计价」和「节假日按谷价」。

![输入框下方状态栏里的费用按钮](docs/preview.svg)

## 功能

- 在输入框下方的状态栏（插件自带的 activity / usage 徽标旁）显示硬币图标 + `¥金额`；会话还没有计费记录时不显示。
- 点按钮打开面板：`本会话费用` 与总金额，峰时 / 谷时两行（本会话有 token 落在峰时的时候才出现）或统一价，缓存命中 / 未命中输入 / 输出的 token 合计，以及**按模型的明细**（一个会话切了多个模型时分行显示，费用从高到低）。
- 面板里的「配置价目」进入可视化编辑：每个模型的显示名、匹配规则、单价、峰谷开关、节假日开关，以及全局的时区偏移。
- 价目保存在本浏览器的 `localStorage`（键 `dsh.session-cost.card.v2`），保存后立即重算，不需要重新折叠日志或重启会话；「恢复默认」丢掉本地价目，回到插件行配置给的默认值。
- 按每条请求的**结算时刻**（`assistant/message` / `assistant/attempt` 事件的时间）判定峰谷；同一步骤的流式样本会被最终结算替换，重试的尝试单独计费。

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
3. 点「配置价目」后可以：
   - 改每个模型的 `显示名` 和 `模型匹配`（模型匹配是模型 id 的大小写不敏感子串，例如 `flash` 匹配 `deepseek-v4.1-flash-1017`；先匹配到的条目生效）；
   - 开关 `峰谷计价`：打开时，`高峰时段` 和 `高峰价` / `谷时价` 两组数字直接显示在这个开关下方；关掉后该模型全天一个价，只留一组 `单价`，汇总里记为「统一价」；
   - 开关 `节假日按谷价`：打开时，星期几的方格（日 一 二 三 四 五 六）直接显示在这个开关下方，选中的星期几全天按谷价；默认选的是 六 和 日；
   - 改每个模型的 `高峰时段`（`HH:MM-HH:MM`，可以逗号分隔写多段，本地时间、起点含、终点不含）；
   - 编辑高峰价 / 谷时价（或统一价）的 命中、未命中、输出（元 / 百万 tokens）；
   - 添加或删除模型；
   - 改全局的 `时区偏移（分钟）`，480 就是北京时间。
4. 点「保存」写入本浏览器并立即生效；「取消」放弃这次修改；「恢复默认」回到默认价目。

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
- 价目存在浏览器本地，不写回 profile、也不进 DSH 设置；不同浏览器各自保存自己的一份，行配置只负责给所有人同一套默认值。

## 已知限制

- 峰谷按结算时刻判定：跨越 08:00 / 22:00 的一次请求整体归入其结算时刻所在的那一段。
- 只统计当前会话自己的日志；子代理的子会话各自显示自己的费用。
- 价目只保存在当前浏览器，换设备 / 换浏览器不会同步（默认值仍来自插件行）。
- 价目由使用者维护，不保证与真实账单一致。

## 开发

```sh
node test/fold.mjs      # Host 折叠：分钟桶、样本替换、重试、默认价目
node test/pricing.mjs   # Client 计价引擎：峰谷、开关、节假日、多模型
pnpm pack --pack-destination dist
```

## License

MIT

---

An English summary: a DSH bundle that adds a session-cost pill under the composer, next to the activity and usage pills. The Host folds billed usage from the session log into per-model token buckets stamped with their settlement minute and computes no money; the Client prices those buckets with an editable rate card (per-model match, peak-pricing and holidays-off-peak switches, windows, rates, plus the UTC offset) stored in `localStorage`, so configuration is visual and takes effect immediately.