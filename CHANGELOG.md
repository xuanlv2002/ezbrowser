# Changelog

## 0.1.0 — 2026-12-20

首个公开版本：Chrome MV3 扩展（Chrome 114+），侧边栏页面引导 Agent。

### 新增
- **侧边栏 Agent 对话**：原生 Side Panel（不遮挡页面），流式输出、思考块折叠、工具调用分组折叠、上下文窗口用量圆环；支持任意 OpenAI 兼容 `/chat/completions` 接口（默认 DeepSeek）。
- **`guide(steps[])` 步骤线引导**：一次调用执行整条规划（1~8 步）——整页压暗 + 目标元素聚光开洞 + 文字标签 + 可选按钮。四种步骤：
  - `input:true` 输入型：聚光聚焦输入框，等用户填完点蒙版按钮确认，回传 `value` / `filled`；
  - `manual:true` 手动型：上传/选文件等用户自己操作的步骤，不代点，用户操作完点确认（`input[type=file]` 等自动按 manual 处理）；
  - 带 `button` 的点击型：共享点击 + 自动观察页面变化（DOM 变动 / URL 跳转）；
  - 无按钮：纯展示，画完即返回。
- **`ui_click(selector)` 直接点（仅纯界面操作）**：展开/折叠、打开下拉菜单、切 tab 等——内容折叠或被弹层挡住时由 AI 直接展开，再用 list_elements / highlight / guide 去指；表单提交/重置按钮、会跳转的链接、文件选择框、文字像提交/保存/删除/支付/发送/登录/上传/确认的元素会被拒（改用 guide）。
- **蒙版层** `src/content/overlay.js`：busy 遮罩、聚光挖洞、标签/按钮自动避让视口边缘、逐帧跟随目标元素、点空白处按钮抖动提醒、右上角「退出引导」按钮（点击即停止本轮并在对话记录插入 `<end_reason>`）。
- **全屏标注层** `src/content/mask.js`：透明 canvas，`highlight` / `arrow` / `label` / `zoom` / `scroll_to` / `clear_marks` / `undo_mark`；选择器锚定 DOM 元素、实时测量矩形、滚动/重排自动重绘。
- **页面感知**：每次发消息前自动插入 `<agent_status>`（标题 / URL / 视口 / 视口内可交互元素紧凑索引）；`list_elements` 只列视口内可见元素；`read_text`、`take_screenshot`。
- **所有 tab 共用一个会话框**：侧边栏按窗口共享，会话历史存 `chrome.storage.local` 并同步；切 tab 不换会话，Agent 总是操作当前激活的 tab。
- **新标签页 / 页面跳转接管**：引导点击打开新标签页（`target=_blank` / `window.open`）时自动接管新 tab 并继续规划；整页跳转后重取页面信息继续循环。
- **打断记录**：用户主动停止 / 切换标签页 / 退出引导时，对话记录插入 user 角色的 `<end_reason>` 块（停止原因 + 时间），持久化并在重载后恢复。
- **说明文档与架构图**：`docs/ARCHITECTURE.md` + 手绘风格 SVG（架构、Agent Loop、guide 生命周期、工具地图）；`dev/` 下提供引导测试页与 mock 侧边栏。

### 变更与修复
- 高亮框在聚光压暗 / 思考遮罩下不再发灰：压暗改用 `clip-path: path(evenodd, …)` 镂洞——不仅挖引导目标的洞，也把场景里所有 `highlight` 框（`MP.Scene.holes()`）挖出来，框内保持明亮可见；`#mp-spot` 的 `box-shadow` 压暗拆成独立的 `#mp-spotdim` 压暗层；镂洞位置每帧同步（滚动 / 标注变化自动跟上）。
- 标注层放到引导蒙版**之上**（canvas z-index 2147483644 → 2147483647）：之前 highlight / label 在蒙版下面，引导聚光的压暗罩盖在它们上面，圈框发灰、文字被压得看不清。canvas 是 `pointer-events:none`，不影响点击。
- 切 tab 立即停止；引导点击打开新标签页并切过去时不误停（只有这一步确实点过才接管，`onActivated` 延后判定，先登记 `runTabId` 再等加载）。
- 内容脚本幂等（manifest + `executeScript` 重试不会重置 `mask.js` 状态，修 `highlight` 报 `reading 'style'` null）。
- 隐藏目标（如 `opacity:0` 的 `input[type=file]`）不列入元素清单；`guide` 聚光 / `highlight` 改打在它看得见的祖先容器上。
- `absRect` 支持挂在 shadow DOM 里的 iframe。
- 兼容 DeepSeek 新模型的 DSML 文本工具调用（content 里的 `<｜DSML｜calls>` 转成普通 `tool_calls`，界面不显示原始标记）。
- 引导点击导致整页跳转后 Agent 继续循环；跳转后等页面加载完再截图。
- 无按钮步骤按文字长度停留阅读时间（`step.dwell` 可覆盖）。
- 侧边栏输入框单行文字垂直居中；`<end_reason>` 以居中分隔线提示展示；停止时执行中的工具行标为「已停止」。
