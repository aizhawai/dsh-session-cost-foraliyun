# dsh-session-cost-foraliyun

给 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）输入框下方的状态栏加一个**费用徽标**：按「价目表 + 峰谷时段」算出当前会话花了多少钱，并按模型分行列出。

默认价目表适配**阿里云百炼按量付费**的 DeepSeek 模型；要加别的模型，加一段配置就行，不用改代码。

![状态栏里的费用徽标](docs/preview.svg)

## 功能

- 状态栏第三个徽标显示本会话累计费用（硬币图标 + 金额），随每次模型调用实时更新。
- 悬停查看：总额、峰时费用、谷时费用、缓存命中 / 未命中 / 输出 token、按模型的费用明细。
- 峰谷按**每条请求自己的时间戳**判定；同一步骤的流式样本会被最终结算替换，不会重复计费；失败重试的尝试单独计费。
- 未匹配价目的模型不会算错总账：徽标仍显示已计价部分，提示里标注「无价目，未计入」。
- 只读会话日志，不发网络请求；关闭插件后徽标与 `sessionCost` 投影一起消失。

## 安装

DSH 插件包（bundle），三种装法任选：

**1. GitHub 直装**（需要 profile 里能跑 pnpm 与 git）

在 DSH 会话里对 agent 说：

> 安装 github:aizhawai/dsh-session-cost-foraliyun

或者调用 `plugin_manager` 的 `install_bundle`，target 填 `github:aizhawai/dsh-session-cost-foraliyun`。

**2. 用 Release 里的 `.tgz`**

下载 Release 附件，然后对 agent 说「安装这个插件包：<tgz 绝对路径>」；该操作需要 danger-full-access 权限或当场批准。

**3. 目录安装**

克隆仓库后，在 **插件 → 添加插件** 选择仓库目录。

装完刷新一次页面。卸载在 **插件** 页面关闭或移除即可。

## 计价

价格单位：元 / 百万 tokens。默认价目表 `aliyun-payg`：

| 项目 | 高峰 | 空闲 |
| --- | --- | --- |
| 缓存命中输入 | 0.04 | 0.02 |
| 缓存未命中输入 | 2 | 1 |
| 输出 | 8 | 4 |

高峰时段：**每天 08:00–22:00（北京时间）**；其余时段按空闲价（高峰价的一半）。这条通道没有节假日例外，需要的话用 `holidays` 配置。

一次请求的费用 = Σ(各自令牌数 × 对应单价) ÷ 1,000,000。缓存写入没有独立单价，按未命中输入计价。

## 配置

配置写在 profile 的 `cordis.patch.yml` 里对该插件行的覆盖；不写就用内置默认值。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `preset` | `aliyun-payg` | 内置价目表。目前提供 `aliyun-payg`；写别的值会回退到它。 |
| `currency` | `CNY` | 显示前缀；`CNY` 显示为 `¥`，其他值显示为 `USD 1.23` 这样。 |
| `utcOffsetMinutes` | `480` | 判定峰谷所用的时区偏移（北京 +480，UTC 用 0）。 |
| `weekdays` | `[0,1,2,3,4,5,6]` | 哪些星期算「高峰日」，0 = 周日。 |
| `peakWindows` | `['08:00-22:00']` | 高峰时段，`HH:MM-HH:MM`，左闭右开，可写多个。 |
| `holidays` | `[]` | 按空闲价处理的日期（`YYYY-MM-DD`）。 |
| `models` | 见上表 | 模型价目数组；**给出就整体替换**预设里的数组。 |

单个模型条目：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `match` | 是 | 模型 id 的**大小写不敏感子串**，例如 `flash` 能匹配 `deepseek-v4.1-flash-1017`。 |
| `label` | 否 | 提示里显示的短名，默认用模型 id。 |
| `cacheHit` / `cacheMiss` / `output` | 是 | `{ peak, offPeak }`，元 / 百万 tokens。 |
| `peakWindows` / `weekdays` / `holidays` / `utcOffsetMinutes` | 否 | 该模型单独的高峰时段；不写就继承全局。 |

### 加一个模型

```yaml
- id: session-cost
  name: 'dsh-session-cost-foraliyun'
  config:
    models:
      - match: flash
        label: DeepSeek Flash
        cacheHit: { peak: 0.04, offPeak: 0.02 }
        cacheMiss: { peak: 2, offPeak: 1 }
        output: { peak: 8, offPeak: 4 }
      - match: pro
        label: DeepSeek Pro
        cacheHit: { peak: 0.30, offPeak: 0.15 }
        cacheMiss: { peak: 9, offPeak: 4.5 }
        output: { peak: 27, offPeak: 13.5 }
```

换一条计费时钟不同的通道时，给该模型写自己的时段即可：

```yaml
      - match: qwen
        label: Qwen
        weekdays: [1, 2, 3, 4, 5]
        peakWindows: ['09:00-18:00']
        cacheHit: { peak: 0.2, offPeak: 0.1 }
        cacheMiss: { peak: 4, offPeak: 2 }
        output: { peak: 12, offPeak: 6 }
```

## 已知限制

- 峰谷按**结算时刻**判定：跨越 08:00 / 22:00 的一次请求整体落在其结算时刻所属时段。
- 只统计当前会话自己的日志；子代理的子会话各自显示自己的费用，不汇总到父会话。
- 价目由使用者维护，不保证与真实账单一致；换通道或调价请同步改 `models` 与时段。
- 没有浏览器截图能力的环境无法自动验证徽标的视觉呈现，首次安装后请自行确认。

## 开发

```sh
node test/fold.mjs                      # 折叠逻辑断言（峰谷边界、替换、重试、多模型）
pnpm pack --pack-destination dist       # 出可安装的 tgz
```

结构：`index.js` 是 Host 端 `sessionCost` 会话投影（计价 + 峰谷判定），`client.js` 是状态栏徽标，`locale/` 是插件页文案，`docs/` 是详情页文档。

## License

MIT

---

An English summary: a DSH bundle that adds a session-cost pill under the composer. It prices each billed request with a peak / off-peak rate card (defaulting to Aliyun Model Studio pay-as-you-go DeepSeek rates), keeps one model entry per `match` substring, and shows the total plus a per-model breakdown on hover. Install with `github:aizhawai/dsh-session-cost-foraliyun` or the release tarball.