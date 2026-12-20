# 架构

ezbrowser 是一个纯前端的 Chrome MV3 扩展，没有后端：模型请求由侧边栏页面直接 `fetch`（扩展页有 `host_permissions`），页面操作在 content script 里完成，截图由 background 调 `chrome.tabs.captureVisibleTab`。

![ezbrowser 架构](assets/architecture.svg)

- **src/background.js（service worker）**：全局配置 `chrome.sidePanel.setOptions({ path: 'src/sidepanel.html', enabled: true })`（不带 tabId）——同一窗口内所有 tab 共用同一个侧边栏文档，没有 per-tab 选项；处理 `mp:capture` 截图消息。
- **src/sidepanel.js**：agent 循环（`runTurn`）、流式模型请求（SSE）、对话 UI、设置、共享会话。Agent 总是操作「当前激活的 tab」：`sendText` 时用 `activeTab()` 拿当前 tab 作为 `runTabId`；监听 `chrome.tabs.onActivated`：切到别的 tab（且不是 Agent 刚打开的新标签页）→ 停掉正在跑的一轮（通知 content 取消 + 清蒙版），会话历史保留。
- **content script**（`src/content/*`，按以下顺序注入）：
  1. `src/shared/tools-schema.js`：工具 schema（与 sidepanel 共用）
  2. `src/content/dom.js`：深查询（穿透 shadow DOM / 同源 iframe）、`absRect`、`selectorOf`
  3. `src/content/mask.js`：静态标注层（canvas，`pointer-events:none`）
  4. `src/content/overlay.js`：引导蒙版层（DOM + CSS，busy 遮罩 / 聚光挖洞 / 标签 / 共享点击按钮 / 点击后变化观察）
  5. `src/content/tools.js`：工具执行器（`guide` 与静态标注、元素收集与索引）
  6. `src/content/main.js`：入口，初始化 + 消息路由

## 消息协议（sidepanel ↔ content）

| 消息 | 方向 | 说明 |
| --- | --- | --- |
| `mp:info` | → content | 取页面信息：title / url / viewport / 视口内可交互元素紧凑索引 |
| `mp:run` | → content | 执行一个工具：`{ name, args }`，异步返回结果对象 |
| `mp:busy` | → content | `{ on, text }`：思考/执行期间叠全屏遮罩（禁止点击）+ 顶部胶囊；不清掉已画的那一步 |
| `mp:guideCancel` | → content | 取消正在等待用户点击的引导步骤 |
| `mp:clear` | → content | 清掉蒙版 / 聚光 / 标注（run 结束时统一发） |
| `mp:capture` | → background | `captureVisibleTab` 截当前可见 tab，回 dataURL |

扩展装/重载之前已打开的 tab 没有 content script：`sendTab` 收到 `lastError` 时用 `chrome.scripting.executeScript` 现场注入 `CONTENT_FILES` 再重试。

## Agent 循环（runTurn）

![Agent Loop](assets/agent-loop.svg)

一次用户发言 = 一轮 run，里面最多跑 `MAX_STEPS = 12` 次「模型 ↔ 工具」往返。

**准备（每轮只做一次）**

1. `mp:info` → 取 `{ title, url, vp, elements }`（`elements` = 当前视口可交互元素的紧凑索引，最多 30 条）。
2. `mp:clear` → 清掉上一轮留下的蒙版与标注。
3. 把 `agentStatus(info)` 作为一条 **user 角色** 的 `<agent_status>` 消息插到用户消息前面（标题 / URL / 视口 / 元素索引）。

**循环体（每步）**

| 步骤 | 做什么 | 细节 |
| --- | --- | --- |
| ① 思考遮罩 | `mp:busy(true, 'AI 正在思考…')` | 全屏半透明遮罩禁止点击 + 顶部胶囊；**不清掉**上一刻画出的那一步 |
| ② 调模型 | `callModel({ messages, tools })` | 流式 SSE，`stream:true` + `stream_options.include_usage`；返回 `content` / `reasoning` / `tool_calls` / `usage`；`usage` 实时刷新工具栏的上下文圆环 |
| ③ 判结束 | 没有 `tool_calls` | 这就是最终回答：`done = true`，记入 `history`（只留最近 16 条），进入 `finally` |
| ④ 执行工具 | `mp:busy(false)` → 逐个 `mp:run` | 结果作为 `role:tool` 推回 messages；绘制类工具自动附一张 `[自动截图]` user 消息（`capturePage()`，缩到 ≤1280px JPEG） |
| ⑤ 回到 ① | 下一轮模型调用 | 模型带着工具结果与截图继续规划 |

**共享会话（所有 tab 共用一个会话框）**

- 侧边栏按窗口共享（全局 `setOptions` 不绑 tab）→ 同一窗口的 tab 切换时面板文档不换，`history` 天然共享。
- 另外把会话持久化到 `chrome.storage.local` 的 `ezbrowser.session`：`{ history, contextUsage, updatedAt, writer }`。
  - `saveSession()`：每轮历史入栈 / `usage` 刷新 / 新对话时写入；`write: INSTANCE_ID` 用来区分自己写的与别的实例写的。
  - 启动时 `storage.local.get(['maskpilot', 'ezbrowser.session'])` 恢复历史 + 用量，非空则 `restoreTranscript()` 把对话记录渲染回来。
  - `storage.onChanged`：别的窗口（或别的面板实例）写入时同步历史 + 重新渲染。

**新标签页接管（点了会开新标签页的按钮）**

1. 点击后原页面变后台 → `overlay.js` 的 `visibilitychange` 监听立刻结束这一步：`{ ok:true, clicked:true, via:'button'|'target', hidden:true }`，guide 步骤线 break。**没看到点击就变后台**（`via:''`、`clicked:false`）= 用户自己切走了：sidepanel 直接 `stopTurn`。
2. `chrome.tabs.onCreated` 持续记录最近创建的 tab（`recentTabs`：`{id, windowId, openerTabId, ts}`，保留 15s）。
3. 只有这一步真的被点过（`lastStep.clicked`）才接管：`takeOpenedTab(runTabId, toolStartedAt)` 匹配 `ts >= guide 调用开始` 且 `openerTabId === 原 tab`（个别 `window.open` 不带 opener：同窗口、无 opener 的也算）→ 消费掉。
4. `chrome.tabs.onActivated` 不立即判定，延 200ms 再看（`onCreated`/`onActivated` 到达顺序不保证，接管也要等 guide 返回才登记）：`info.tabId === runTabId` 或 `isGuideOpenedTab(tabId)`（当前有 guide 在等用户点击，且该 tab 是这次 guide 期间由原 tab 打开的）→ 放行给接管；否则（用户切到了别的 tab）→ `stopTurn`。
5. 接管：**先** `tabId = runTabId = 新 tab`（不等加载完，避免接管期间到达的 onActivated 被当成切走）→ `waitTabComplete` 等加载完 → 结果替换为 `{ ok:true, openedTab:true, tabId, url, title, message }` → 与整页跳转同一个分支：`pullInfo` 重取 `mp:info` → 补一条新标签页的 `<agent_status>` → 继续循环。

**guide 的特殊收尾**

- **页面跳转（navigated）**：点带 button 的步骤时整页导航 → 当前页 content script 被销毁，`sendTab` 的 Promise 被 reject。`waitTabMoved` 轮询 `chrome.tabs.get` 确认 URL 已变 → 记为 `{ ok:true, navigated:true, url, title }`，这条步骤线断开（`stopped`），等 `tab.status === 'complete'` → `pullInfo` 重新取 `mp:info` → 补一条 `<agent_status>` → **继续循环**让模型在新页面上继续规划。
- **打开新标签页（openedTab）**：见上。同样 `stopped`、补 `<agent_status>` 后继续循环。
- **失败 / 被取消**：同样 `stopped`，把结果回给模型让它继续——**不是结束 run**。

**出口**

- 正常完成：最终回答入 `history` → `finally` 里 `mp:clear`。
- 用户点停止 / 切到别的 tab（`chrome.tabs.onActivated`，且不是引导点击刚打开的新标签页）：`stopTurn(reason)` → `turnId++`、`abort()`、向页面发 `mp:clear`（取消等待中的引导步骤 + 撤遮罩 + 清标注）；并在对话记录里补入本轮用户消息（`pendingUserText`，还没入过 history）+ 一条 **user 角色**的 `<end_reason>\n停止原因: …\n停止时间: yyyy-MM-dd HH:mm:ss\n</end_reason>` 块（`saveSession` 持久化，UI 以弱化的 `msg user end-reason` 气泡显示，重载后由 `restoreTranscript` 按同样样式恢复）。原因：点击停止 =「用户主动停止」，切 tab =「切换了标签页」。会话历史不丢，在新 tab 继续聊天即可。验证脚本：`dev/panel-mock.html` + `dev/mock-chrome.js`（模拟 openTab / openTabEarly / switchAway / blockingSwitch）。
- 页面在扩展装/重载前已开着：`sendTab` 收到 `lastError` 时用 `chrome.scripting.executeScript` 现场注入 `CONTENT_FILES`（6 个文件）再重试。

## 模型请求

- 流式 SSE（`streamOnce`）：`content` / `reasoning_content` / `tool_calls` 增量累积；`usage` 用于上下文用量。
- **DSML 容错**：DeepSeek 新模型偶尔把工具调用写成 `content` 里的 `<｜DSML｜calls><｜DSML｜invoke name="…"><｜DSML｜parameter …>` 文本。`streamOnce` 结束后 `extractDsml()` 把它抽出转成普通 `tool_calls`，并从 content 删掉；流式渲染用 `stripDsmlPreview()` 隐去未闭合的 DSML 尾巴。
- 图片回退：模型 400/422 不接受图片 → `stripImages` 去图重试一次。

## guide 步骤线

![guide 步骤线生命周期](assets/guide-lifecycle.svg)

`guide({ steps: [{ selector, text?, button?, input?, manual?, dwell? }] })` —— 一次调用传 1~8 步（系统提示建议 1~4 步），执行期间不再请求模型。

| 阶段 | 行为 |
| --- | --- |
| 定位 | `queryOne(selector)`；找不到 / 尺寸为 0 → 该步 `{ ok:false, error }` 并 **break** |
| 进视口 | 不在视口里 → `scrollIntoView({ block:'center', behavior:'instant' })` + 等 3 帧 |
| `input:true`（输入型） | 聚光照亮并 `el.focus()` 输入框，阻塞等用户填写后点蒙版按钮确认（默认文案「填好了，继续」，可用 `button` 自定义）→ resolve `{ ok, input:true, value, filled, url, title, ms }`（`value` 读 `el.value` / 可编辑区的 `innerText`）；不点击目标元素 |
| `manual:true`（手动型，上传/选文件等） | **不代点**（代点 file input 会弹系统文件选择框）；聚光照亮目标，MutationObserver 记录期间页面变化；用户自己操作后点蒙版按钮确认（默认「我已完成，继续」）→ resolve `{ ok, manual:true, done:true, changed, url, title, ms }`。目标是 `input[type=file]` / 包着 file input 的 label / `for` 指向 file input 的 label 时**自动按 manual 处理**（即使模型错给了 button） |
| 无 button | `showStep(el, { text })` 后 **立即返回** `{ drawn:true, stayed:isLast }`：步骤线中间停 `max(1600, 600 + 110×字数)` ms（`step.dwell` 可覆盖）自动进下一步；最后一步留在屏幕上 |
| 有 button | `showStep(el, { text, button }, trigger)` 后阻塞等用户：点蒙版按钮 → `el.click()`；或直接点洞里的真实元素 → 两者都进入「观察」 |
| 观察 | `MutationObserver`（忽略自己 UI 的变动，变化后静默 260ms 才算稳定）+ URL 轮询 80ms + 硬超时 1800ms + `visibilitychange`（页面变后台→提前结束）→ resolve `{ ok, clicked:true, via, changed, urlChanged, hidden?, url, title, ms }`；`hidden:true` 时 guide 步骤线 break |
| 退出引导 | 每个 showStep 时右上角显示 `#mp-exit` 「退出引导」按钮：点击 → 取消当前步骤（结果 `{ ok:false, cancelled:true, exited:true, error:'用户退出引导' }`，步骤线 break）+ `runtime.sendMessage({type:'mp:exit-guide'})` → sidepanel `stopTurn('用户退出引导')`（对话记录插入 user 角色的 `<end_reason>` 块，停止原因「用户退出引导」） |
| 汇总 | 全部步骤结果按步骤序组成 `steps[]`，`message` 是每步一行的人读摘要；任一步失败/取消即 break |

- **同一时刻屏上只有一步**：`showStep` 开头 `clearStep`，是替换而不是叠加。
- **蒙版 DOM**（`src/content/overlay.js`）：`#maskpilot-ui`（全屏、`pointer-events:none`）里：`#mp-dim`、`#mp-busyblk`（busy 挡点击）、`#mp-spotdim`（聚光压暗层，`clip-path: path(evenodd, …)` 在压暗上镂洞：引导目标 + `MP.Scene.holes()` 的 highlight 框）、`#mp-spot`（聚光亮圈：白边 + 蓝圈 + 光晕）、四个 `.mp-blk` blocker（洞外拦截点击/滚轮，点空白 → 按钮抖一下 `mp-shake`）、`#mp-tipbox`（文字 + 按钮，自动避让视口边缘）、`#mp-pill`（busy 胶囊）、`#mp-exit`（右上角「退出引导」按钮）。压暗镂洞期间每帧 `syncClips()`（滚动/标注变化自动跟上）。
- 目标元素位置用 `requestAnimationFrame` 逐帧跟随（滚动、重排、侧边栏挤压）。
- 可见锚点：目标是 `opacity:0` / `display:none` 这类看不见的元素（上传组件常把 `input[type=file]` 藏起来）时，聚光与 `highlight` 改打在看得见的祖先容器上（`MP.Dom.visibleAnchor`）；`list_elements` / `<agent_status>` 不列出看不见的元素（`MP.Dom.isHidden`）。
- 内容脚本幂等：`mask.js` / `overlay.js` / `main.js` 重复注入（manifest + `executeScript` 重试）时直接返回，不重置闭包状态（否则 `MP.Scene` 的 canvas 变 null → highlight 报 style 错误）。
- 生命周期 = 一次 run：`mp:clear` 在 `runTurn` 的 `finally` / `stopTurn` / 新对话时发。

## 工具地图

![工具地图](assets/tools-map.svg)

所有工具以 **CSS 选择器** 锚定 DOM 元素，坐标由 `getBoundingClientRect()` 现场测量（iframe 内叠加 frame 偏移），模型不猜像素。

## 工具清单（`src/shared/tools-schema.js`）

| 工具 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `guide` | `steps[]`：`selector`、`text?`、`button?`、`input?`、`manual?`、`dwell?` | `{ ok, steps[], message }` | 主力：步骤线引导（见上）；`input:true` 的步骤阻塞等用户填写并回传 `value`；`manual:true` 的步骤不代点、等用户自己操作后确认 |
| `highlight` | `selector`、`color?`、`anim?`、`fill?`、`pad?` | `{ ok, drew:true, message }` | 圆角框圈出匹配元素（最多 10 个），自动滚到可见处 |
| `arrow` | `from`、`to`、`color?`、`anim?` | `{ ok, drew:true, message }` | 从 from 元素边缘指向 to 元素边缘 |
| `label` | `selector`、`text`、`side?`、`color?`、`size?`、`anim?` | `{ ok, drew:true, message }` | 元素旁写短字（≤16 字），自动避让视口边缘 |
| `zoom` | `selector`、`scale?`（1~3）、`side?` | `{ ok, drew:true, message }` | 把元素画面放大截出来贴旁边 |
| `ui_click` | `selector` | `{ ok, clicked:true, changed, urlChanged, shot:true, message }` | **AI 直接点**：仅限展开/折叠、打开下拉、切 tab 等纯界面操作（不提交表单、不跳转、不碰写接口）；先把折叠内容展开再绘制。守卫 `uiClickBlock()` 拒绝：表单提交/重置按钮（含 form 内无 type 的 button）、会跳转的 `<a>`、文件选择框、文字像提交/保存/删除/支付/发送/登录/上传/确认等元素——被拒时改用 `guide`。点击后 `waitSettle()`（quiet 220ms / hard 1300ms）等页面稳定 |
| `scroll_to` | `selector`、`block?`（center/start/end） | `{ ok, shot:true, message }` | 滚到元素 |
| `clear_marks` / `undo_mark` | —— | `{ ok, drew:true, message }` | 清空 / 撤销最近一个标注 |
| `read_text` | `selector?`、`max?`（默认 4000） | `{ ok, message }` | 读整页或某元素文本（含矩形） |
| `take_screenshot` | —— | `{ ok, shot:true, message }` | 拍一张当前页面（含蒙版） |
| `list_elements` | `filter?`、`max?`（默认 60） | `{ ok, message }` | 视口内可交互元素索引；`<agent_status>` 已带，一般不用再调 |

- 工具执行器在 `src/content/tools.js`；`drew`/`shot` 为 true 时 sidepanel 会在本轮工具执行完后附一张 `[自动截图]` 给模型核对。
- 静态标注层是 `src/content/mask.js`（canvas，`pointer-events:none`，z-index 2147483647 在引导蒙版层 2147483646 之**上**：聚光靠 box-shadow 压暗洞外，标注若在蒙版下会发灰、文字看不见）；引导蒙版是 `src/content/overlay.js`（DOM + CSS）。注意：canvas 盖在上面但不吃点击，引导的标签/按钮仍在 canvas 下面（canvas 透明区域透出 DOM）；若标注恰好盖在标签上可能遮挡文字（属于叠加使用场景，偶尔出现）。

## 模型与设置

- 设置存 `chrome.storage.local`，key 仍为 `maskpilot`（兼容历史配置）。字段：`baseUrl` / `apiKey` / `model` / `contextWindow`（默认 128000，仅用于用量显示）。
- 共享会话存 `ezbrowser.session`：`{ history, contextUsage, updatedAt, writer }`。
- 上下文用量：请求带 `stream_options: { include_usage: true }`，流末尾的 `usage`（prompt + completion）刷新工具栏的圆环 + `已用 / 窗口`；新对话归零。
- 默认 Base URL `https://api.deepseek.com/v1`，模型 `deepseek-chat`；`stream: true` 读 SSE，兼容 `reasoning_content`。
- 模型不接受图片（400/422）时去掉图片重试一次并提示。

## 本地测试

`dev/harness.html` 是一个登录表单测试页，直接以 `file://` 打开即可（无需装扩展）。它加载 content 脚本并在 `window` 上暴露：

- `runGuide(steps)`：触发一条步骤线（返回 `'started'`；结果看 `window.__guideResult` / `window.__guideRunning`）
- `indexInfo()`：看当前视口的元素索引
