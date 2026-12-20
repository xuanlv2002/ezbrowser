# Changelog

## Unreleased

### 新增
- `guide` 新增手动型步骤 `manual:true`（上传/选文件等用户自己操作的步骤）：不代点，聚光照亮目标，用户操作完点蒙版按钮确认（默认「我已完成，继续」），返回 `manual:true / changed`。目标是 `input[type=file]` 或包着 file input 的 label 时自动按 manual 处理（即使模型给了 button）。解决上传页面上蒙版代点上上传按钮 → 弹系统文件选择框 → 脚本拿不到结果、页面也没变化、引导卡住的问题。
- 蒙版右上角新增「退出引导」按钮：点击 → 取消当前步骤、清掉蒙版，并通知侧边栏 `stopTurn('用户退出引导')`（对话记录插入 user 角色的 `<end_reason>` 块，停止原因「用户退出引导」；重复发送/非当前 tab 不重复处理）。
- 打断记录：用户主动停止 / 切换标签页导致一轮被打断时，对话记录里插入一条 user 角色的 `<end_reason>\n停止原因: …\n停止时间: yyyy-MM-dd HH:mm:ss\n</end_reason>` 消息（同时把本轮未写入 history 的用户请求补进去），持久化进共享会话；UI 以弱化的 `end-reason` 气泡显示，重载后恢复；系统提示告知模型它不是指令。
- `guide` 新增输入型步骤 `input:true`：聚光照亮并自动聚焦输入框/文本域，阻塞等用户填写后点蒙版按钮确认（默认文案「填好了，继续」），结果带回用户填的值 `value` / `filled`，再继续下一步。解决“需要填写的步骤还没填就自动跳到下一步”的问题。
- 所有 tab 共用一个会话框：侧边栏改为按窗口共享（background 用全局 `sidePanel.setOptions({ path, enabled })`，不再按 tab 绑定）；会话历史存 `chrome.storage.local` 的 `ezbrowser.session`（`history` + `contextUsage`），面板启动/重载时恢复并可重新渲染对话记录，`storage.onChanged` 同步其它窗口的写入。切 tab 不换会话；Agent 总是操作当前激活的 tab。
- 「点击开新标签页」支持（target=_blank / window.open）：点击后原页面变后台 → content script 用 `visibilitychange` 立即结束这一步（`hidden:true`，步骤线 break）；sidepanel 用 `chrome.tabs.onCreated` 记录的新 tab 识别并接管（切到新 tab → 等加载完 → 重取 `mp:info` → 补一条新标签页的 `<agent_status>`），结果标记 `openedTab:true` 回给模型继续。

### 文档
- 新增讲解图：`docs/assets/agent-loop.svg`（runTurn 循环）、`docs/assets/guide-lifecycle.svg`（guide 步骤线生命周期）、`docs/assets/tools-map.svg`（工具地图）；`docs/ARCHITECTURE.md` 里的 ASCII 代码块换成图片 + 详细表格（Agent 循环逐步说明、工具清单参数/返回）。

### 修复
- DeepSeek DSML 文本工具调用：DeepSeek 新模型有时把工具调用写成 content 里的 `<｜DSML｜calls><｜DSML｜invoke name="…"><｜DSML｜parameter …>…` 文本（不在 `tool_calls` 字段）。现在 `streamOnce` 结束后用 `extractDsml()` 把它从 content 里抽出、转成普通 `tool_calls` 继续执行（文本部分保留为回复）；流式展示用 `stripDsmlPreview()` 把未完成的 DSML 尾巴也除掉，界面不再出现原始 DSML 标记。兼容全角/带空格的竖线写法与 `string="true"`/`false` 参数。
- `highlight` 报错 `Cannot read properties of null (reading 'style')`：内容脚本可能被注入两次（manifest 声明 + sidepanel `sendTab` 失败后用 `executeScript` 注入），`mask.js` 没有幂等保护，二次执行把闭包里的 canvas/ctx 重置成 null。现在 `mask.js` 开头 `if (MP.Scene) return;`，且 `ensureCanvas` / `redraw` 在缺 canvas 时懒加载 `init()`。
- 隐藏目标（如上传组件里 `opacity:0` 的 `<input type=file>`）导致聚光/高亮画在莫名其妙的位置：新增 `MP.Dom.isHidden` / `visibleAnchor`。`list_elements` / `<agent_status>` 不再列出看不见的元素；`guide` 聚光与 `highlight` 遇到看不见的目标时改打在它看得见的祖先容器上（`highlight` 同步换成锚点的选择器）；系统提示提醒上传步骤选看得见的「上传」按钮/区域。
- `absRect` 对挂在 shadow DOM 里的 iframe（`window.frameElement` 为 null）也补上 frame 偏移。
- 侧边栏输入框单行时文字不居中：textarea 高度从 22px 改为 30px（与发送按钮同高，上下各 4px 内边距 + 22px 行高），`fitInput` 的最小高度同步改为 30。
- 切 tab 的停止判定：> 用户切到其它 tab 立刻停止；但「引导点击按钮打开新标签页并切过去」不误停。
  - `overlay.js`：没看到点击就变后台（`visibilitychange` 时 `via` 为空）→ 返回 `clicked:false`、`via:''`，不再冒充「点了按钮」；sidepanel 见到 `hidden && !clicked` 直接 `stopTurn`。
  - 接管收紧：只有这一步 `clicked` 才认领新标签页；新标签页须为这次 guide 调用期间由原 tab 打开（`openerTabId === 原 tab`，或无 opener 的同窗口新建）。
  - `onActivated` 延 200ms 再判定（`onCreated`/`onActivated` 到达顺序不保证），先看是否已被接管 / 是否当前 guide 期间打开的；先登记 `runTabId = 新 tab` 再等加载，避免接管期间被误判为切走。
  - 新增 `dev/panel-mock.html` + `dev/mock-chrome.js`：mock chrome 环境端到端验证 openTab / openTabEarly / switchAway / blockingSwitch。

### 变更
- 目录重整：运行时源码统一收进 `src/`（`background.js`、`sidepanel.*`、`content/`、`shared/` 全部迁入），图标改为 `assets/`；根目录只留 manifest / 配置 / 文档。
- 架构图改为 SVG：`docs/assets/architecture.svg`（嵌入 `docs/ARCHITECTURE.md` 顶部，不再用 ASCII 代码画图）。
- 新增上下文窗口用量指示：工具栏显示「圆环 + 已用 / 窗口」（如 `12.4k / 128k`），每次模型响应后按 usage（prompt + completion）实时刷新；达到 70% / 90% 变色提醒；点击可修改窗口大小（设置里新增「上下文窗口（tokens）」，默认 128000）；新对话归零。
- 顶栏合并：「新对话」与「清空蒙版」合为一个按钮——点「新对话」同时清空会话上下文与当前页的蒙版/标注（移除独立的垃圾桶图标）。
- 放慢引导节奏：步骤线中间的无按钮步骤从固定 700ms 改为按文字长度计算阅读停留 `max(1600, 600 + 110×字数)` ms，可用 `step.dwell` 显式覆盖；文字/聚光/按钮淡入淡出略延长（.16s → .24s，标签新增淡入上浮，按钮淡入延迟 140ms）。

## 0.3.0 — 2026-12-20

### 新增
- `guide(steps[])` 步骤线引导工具：一次调用执行整条规划（1~8 步），整页压暗 + 目标元素聚光开洞 + 文字标签 + 可选一个按钮。
- 共享点击：带 `button` 的步骤，点蒙版按钮 = 点击目标元素本身；点击后自动用 MutationObserver / URL 轮询观察页面变化，结果回传模型后继续下一步。
- 引导蒙版层 `src/content/overlay.js`：busy 遮罩（AI 思考/执行中禁止点击）、聚光挖洞、标签/按钮自动避让视口边缘、目标元素滚动跟随、点击遮罩空白处按钮抖动提醒。
- 每个 tab 一个独立的侧边栏 Agent 窗口（`sidePanel.setOptions` 按 tab 绑定）；切到其他 tab 停止本页正在执行的 Agent。
- `<agent_status>`：每次 user 发言前自动插入一条 user 角色的页面状态（标题 / URL / 视口 / 视口内可交互元素紧凑索引）。
- 页面跳转后自动取新页面信息重新交底给模型，继续循环。

### 变更
- 蒙版生命周期 = Agent 一次 run：无按钮步骤画完立即返回、留在屏幕上（下一步替换）；run 结束（最终回答 / 停止 / 切 tab）统一清掉。
- 移除「附截图」开关：发消息时不再附带页面截图（需要看页面时由 Agent 调 `take_screenshot`）。
- `list_elements` 只返回视口内元素，与 `<agent_status>` 共用元素收集与索引逻辑。
- `src/content/mask.js` 的标注层 z-index 降到引导蒙版层之下。

### 修复
- 引导点击导致整页跳转后 Agent 停住不继续 loop（`stopped` 被误当成 run 结束）。
- 跳转后截图截到白屏（等 `tab.status === 'complete'` 再截）。

## 0.2.0

- 原生 Side Panel（压缩页面宽度不遮挡）+ 全屏透明 canvas 标注层。
- 工具：`list_elements` / `read_text` / `highlight` / `arrow` / `label` / `zoom` / `scroll_to` / `clear_marks` / `undo_mark` / `take_screenshot`。
- 选择器锚定 DOM 元素、实时测量矩形；滚动 / 重排自动重绘；绘制后自动截图回传模型。
- 流式对话、tool block 折叠组、截图自检闭环（最多 12 步）。

## 0.1.0

- 初版：侧边栏对话 + 蒙版基础绘制。
