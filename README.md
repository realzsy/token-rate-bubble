# Token 速率气泡 ｜ Token Rate Bubble

在 PI-Desktop 的聊天输入框旁，实时看到模型当前的生成速度（≈ token/s），就显示在 OpenCode 额度气泡的左边。

---

## 中文

### 它做什么

聊天输入框右侧、**OpenCode Go 额度气泡的左边**常驻一枚小指示器：

- 形状和额度气泡同一排：彩色圆点 + `≈ 42 tok/s`，字号、内边距、行高与额度气泡对齐。
- **加载后立即出现**：还没测到速度时显示暗态占位 `— tok/s`，不再等到第一次读数才渲染；测到速度后直接替换为 `≈ 42 tok/s`。
- **正在输出**时圆点变成绿色并轻微脉冲，文字提亮，数字每 0.2 秒刷新一次。
- **停顿或回合结束**（思考中、跑工具、回答完了）时圆点变暗、不再脉冲，保留**最后一次测到的速度**，而不是跳回 0。
- **每个对话独立**：只采样当前可见的那个对话窗格（`.session-pane[data-visible="true"]`），每个对话有自己的速度跟踪器；后台对话即使仍在输出也不会串进来，切换对话时显示那个对话自己的上次读数（没测过则是占位 `— tok/s`）。
- 中文 / 英文界面自动跟随 PI-Desktop 的语言。

### 速度是怎么来的

PI-Desktop 目前不向插件提供流式 token 增量，所以插件用「界面上已经渲染出来的输出文本」来估算速度：

- 生成时，助手答案写进 `.assistant-turn-fragment.streaming` 气泡；展开的思考过程写进 `.thinking-prose`。
- 每 200 ms 采样一次这些节点里新增的文本，按与 PI-Desktop 自带「生成速度」读数相同的口径折算 token：**中文约 1 字 1 token，其他约 4 字符 1 token**。
- 取最近 **1.5 秒**窗口里的增长量求速度，再稍作平滑；至少要积累约 0.6 秒的持续输出才给出第一个读数，避免把一瞬的抖动当成速度。
- 停顿的时间不计入分母，所以回合结束时留下的数字就是刚才真实的生成速度，而不是被停顿稀释后的值。
- 只统计**当前可见对话**的助手输出片段；同一窗口里其他后台会话的 `.session-pane` 是隐藏的，不参与计算，也不会和当前对话加总。

> 这是**估算值**，不是供应商账单里的精确 token 数：渲染后的 Markdown 与原始流略有差别，中英文混排的折算也只是经验值。看相对快慢、排查「模型是不是变慢了」足够用。

### 它为什么在最左边

插件注册的是输入框右侧的 `composerControl` 插槽，并把宿主给它的插槽容器设成 `order: -1`，因此在右侧那一排里永远排第一个——OpenCode 额度气泡正好在它右边。顺序不依赖两个插件谁先加载；没装额度气泡时它就安静地待在最左端。

### 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `renderer.extension` | 在聊天输入框旁绘制本插件自己的指示器 |

- **没有任何网络请求**（manifest 里没有 `net`），也不访问任何域名。
- **不申请** `fs`、`session`、`usage` 等权限，不读对话记录、不读文件、不读凭据。
- **不调用主进程**：`main.js` 是空壳（manifest 要求必须有主入口），所有逻辑都在渲染进程里，只在当前窗口的 DOM 上做只读观察。
- 不写设置、不落盘、没有缓存文件。

### 安装

1. 从仓库的 `dist/` 取最新的 `.piplug`，在 PI-Desktop 的插件页安装；或
2. 打开插件页的 **Load development plugin**，指向本目录，保存文件后会自动重载。

### 已知限制

- 安装后还没开过一次持续输出的回合时，气泡保持占位 `— tok/s`；下一次模型连续写答案或展开思考约 0.6 秒后就会出现数字。
- 只能在**当前可见的聊天窗口**里工作：如果生成过程中把对话滚到很远导致流式气泡被虚拟化卸载，读数会暂时停在最后一个值。
- 思考内容默认折叠时看不到文本，所以「只在思考、还没开始写答案」的阶段不会更新读数：有读数时保持上一次，没读数时保持占位。
- 子代理面板里的流式输出不计入。

---

## English

### What it does

A small readout pinned beside the chat composer, **to the left of the OpenCode Go quota bubble**:

- Same row, same metrics as the quota bubble: a coloured dot plus `≈ 42 tok/s`.
- **Visible as soon as the plugin loads**: before the first measurement it shows a dimmed placeholder `— tok/s` instead of rendering nothing, then switches to `≈ 42 tok/s` once a rate is measured.
- **While output is arriving** the dot turns green and pulses softly, the text brightens, and the number refreshes every 0.2 s.
- **When growth pauses or the turn ends** (thinking, tool calls, answer finished) the dot dims and the chip keeps the **last measured speed** instead of dropping to 0.
- **Each conversation is independent**: only the visible conversation pane (`.session-pane[data-visible="true"]`) is sampled, and every conversation has its own tracker. A background conversation that keeps streaming never leaks in; switching conversations shows that conversation's own last reading (or the placeholder if it has none yet).
- Follows PI-Desktop's language (Simplified Chinese / English).

### Where the number comes from

PI-Desktop does not expose live token deltas to plugins, so the speed is estimated from the output text already rendered in the window:

- While generating, answer text lands in `.assistant-turn-fragment.streaming` bubbles; expanded thinking lands in `.thinking-prose`.
- Every 200 ms we sample how many estimated tokens were added to those nodes, using the same heuristic as PI-Desktop's own "generation speed" readout: **about 1 token per CJK character, about 4 characters per token otherwise**.
- Growth over a **1.5 s** sliding window gives the speed, lightly smoothed. About 0.6 s of sustained output is required before the first reading so a single burst is not mistaken for a rate.
- Idle intervals are excluded from the denominator, so the value left behind when a turn ends is the real speed just measured, not one diluted by pauses.
- Only the **currently visible conversation** is measured. Other sessions mounted in the same window stay hidden (`.session-pane[data-visible="false"]`) and are ignored, so rates from two conversations are never added together or mirrored.

> It is an **estimate**, not the provider's billed token count: rendered Markdown differs slightly from the raw stream, and the mixed CJK/Latin conversion is a rule of thumb. It is accurate enough to see relative speed and to tell when a model slows down.

### Why it sits on the left

The plugin registers in the composer's right-side `composerControl` slot and sets `order: -1` on the host wrapper it is given, so it always comes first in that flex row — with the OpenCode quota bubble right after it. The order does not depend on which plugin loaded first; without the quota plugin it simply stays leftmost.

### Permissions and privacy

| Permission | Purpose |
| --- | --- |
| `renderer.extension` | Draw this plugin's own indicator next to the chat input |

- **No network requests at all** (no `net` in the manifest, no domains).
- **No** `fs`, `session` or `usage` permissions: it does not read transcripts, files or credentials.
- **Never calls the main process**: `main.js` is an empty shell (the manifest requires a main entry); all logic lives in the renderer and only observes the current window's DOM read-only.
- Writes no settings, no files, no caches.

### Install

1. Grab the latest `.piplug` from `dist/` and install it from the Plugins page; or
2. Use **Load development plugin** on the Plugins page and point it at this directory — saving a file reloads it.

### Known limits

- Until the first sustained-output turn after installing, the chip stays on its placeholder `— tok/s`; the number appears once the model has been writing (or expanded thinking) continuously for about 0.6 s.
- Only works in the **visible chat window**: scrolling far away during generation can virtualise the streaming bubble, in which case the readout holds its last value.
- Collapsed thinking has no text in the DOM, so a phase where the model only thinks does not update the number: the last reading is kept, or the placeholder if there is none yet.
- Streaming inside the subagent panel is not counted.

---

## 开发 / Development

```powershell
# Validate the plugin directory
#   → PluginCheck(token-rate)
# Package into dist/io.github.realzsy.token-rate-bubble-<version>.piplug
#   → PluginPack(token-rate)
```

Files:

| File | Role |
| --- | --- |
| `manifest.json` | Plugin metadata, permissions, renderer entry |
| `main.js` | Empty main-process entry (required by the manifest schema) |
| `renderer/rate.mjs` | Composer indicator: sampling, estimator, chip component |
