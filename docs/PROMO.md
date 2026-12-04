# 推广素材（仓库内用，不打包进 tgz）

给这个插件做推广时可以直接粘的几段文案。都只讲"对别人有什么用"，不写本机、测试、校验。

## 1. GitHub 仓库描述（About，一行）

```
DSH 输入框下方的会话费用徽标：按阿里云百炼峰谷价目实时估算，主会话与子 agent 分开算，价目可自定义。
```

英文备用：

```
A DSH composer pill that prices a session and its sub-agents with an editable Aliyun peak / off-peak rate card.
```

## 2. GitHub topics

```
dsh-plugin, deepseek-harness, deepseek, session-cost, cost-tracking, token-usage, billing, aliyun, model-studio, subagent
```

## 3. 群 / 论坛短贴（配 docs/preview.png）

> **DSH 里终于能看到"这条会话花了多少钱、哪个子 agent 花得多"了。**
>
> 阿里云百炼的按量账单要等 T+1，而且只有账户汇总。这个小插件在输入框下面加了个 `¥` 徽标：
> - 按峰谷价目**实时**估算，改价立刻重算（每个模型单独配匹配规则、时段、峰价/谷价、节假日）
> - 面板顶部把 `主会话` 和 `子 agent（n）` 分开列，下面才是每个子 agent 各花多少
> - 多模型混跑分行显示，缓存命中/未命中分开计价
>
> 装：`plugin_manager install_bundle target=github:aizhawai/dsh-session-cost-foraliyun`
> 仓库：https://github.com/aizhawai/dsh-session-cost-foraliyun

## 4. 长文骨架（博客 / 文档站）

标题候选：

- 《阿里云账单要等一天，我先给 DSH 装了个"实时计价器"》
- 《token 不等于钱：给 DeepSeek 会话算一笔峰谷账》
- 《子 agent 的账也要算清楚》

结构：

1. 痛点：百炼账单延迟 + 账户级汇总，开发期控不了成本。
2. 为什么 token 数不够：峰时谷时差一倍、缓存命中与未命中差 50 倍、多模型混跑没法心算。
3. 做法：按结算分钟入桶 → 前端按价目换算（改价不重折）、子会话各自读自己的日志（不重复计费）。
4. 效果：贴 `preview.png`，讲清"主会话 / 子 agent / 合计"三行怎么读。
5. 怎么用：装 + 配价目（截图或 GIF）。
6. 边界：本地估算、不替代对账、不联网。

## 5. 让别人在插件市场里搜到你

DSH 的插件发现页读的是**插件索引 JSON**（format 1），用户自己添加索引 URL。本仓库根目录的 `plugin-market.json` 就是一个可用的索引，添加方式：

插件 → 发现 → 添加索引 → 粘贴
`https://raw.githubusercontent.com/aizhawai/dsh-session-cost-foraliyun/main/plugin-market.json`

搜索命中靠索引里的 `name` / `title` / `keywords` / `description` / `author` / 分类标签，所以关键词里中英都写了（费用、话费、计费、账单、峰谷、cost、billing、token、subagent…）。

## 6. 发版节奏建议

- 功能版本（1.3.0、1.4.0）单独发 Release，说明只写 重点 / 新增 / 修复 / 更新。
- 只改文档或打包的提交不发 Release。
- 每次 Release 换一张新截图，比文字更快被看懂。