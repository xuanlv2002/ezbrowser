# ezbrowser

> AI 在你的浏览器页面上「领着做」——原生侧边栏对话 + 全屏引导蒙版（聚光挖洞 / 文字标签 / 共享点击按钮）。

一个纯前端的 Chrome MV3 扩展：每个 tab 一个独立的侧边栏 Agent 窗口；Agent 先规划一条步骤线，再用 `guide` 逐步演出——整页压暗、目标元素聚光开洞、文字标签、可选一个按钮；点按钮 = 点真实元素（共享点击），点击后自动观察页面变化把结果回给 Agent，继续下一步。

## 核心（v0.3.0）

- **`guide(steps[])`**：一次传入整条步骤线（1~6 步）。
  - 带 `button` 的步骤：出现一个按钮，点它 = 点目标元素；点击后自动观察 DOM 变化 / URL 跳转，把结果回给 Agent，再进下一步。
  - 不带 `button` 的步骤：画完立即返回，留在屏幕上；下一步绘制替换它，或本次 run 结束时整层清掉。
- **蒙版生命周期 = Agent 一次 run**：run 结束（最终回答 / 停止 / 切 tab）统一清掉蒙版与标注；思考期间叠一层「AI 正在思考」遮罩禁止点击，刚画的那步保留可见。
- **每个 tab 一个侧边栏 Agent 窗口**（`sidePanel.setOptions` 按 tab 绑定）；切到别的 tab 就停掉本页正在执行的 Agent。
- **`<agent_status>`**：每次 user 发言前自动插入一条 user 角色的消息，带当前页面（标题 / URL / 视口 / 视口内可交互元素紧凑索引），Agent 不用反复调 `list_elements`。
- 页面元素定位用 CSS 选择器（实时测量，不猜像素）；保留 highlight / arrow / label / zoom / scroll_to / read_text 等静态标注工具。

## 功能

- **原生 Side Panel**：用 Chrome 的 `sidePanel` API，打开时**压缩页面宽度**而不是盖在页面上——页面和蒙版自动重排，不会挡住标注；面板布局简洁（顶栏 / 消息区 / 输入框 + 工具条）。
- **标注渲染层**：全屏 `<canvas>`，`pointer-events: none`，纯渲染层——点击、滚动、选中、输入全部照常穿过它。标注**锚定在 DOM 元素上**（CSS 选择器）：每次重绘都用 `getBoundingClientRect()` 现场换算，窗口滚动、内部滚动容器、侧边栏压缩页面宽度引起的重排都会自动跟随。
- **引导蒙版层**：全屏压暗 + 目标元素聚光开洞 + 标签 + 按钮；洞外点击被拦截，点蒙版空白处按钮会抖一下提醒。
- **AI 工具（按选择器定位，不猜像素）**：

  | 工具 | 作用 |
  | --- | --- |
  | `guide` | 步骤线引导：聚光开洞 + 标签 + 共享点击按钮，点完观察页面变化回传结果 |
  | `list_elements` | 列出可见可交互元素：唯一 CSS 选择器 + 实时视口矩形 `@x,y 宽×高`（可 filter、可设上限） |
  | `read_text` | 读整页或某元素文本（含矩形信息） |
  | `highlight` | 用圆角框圈出匹配 selector 的元素（可多个、可 `fill`、`anim`） |
  | `arrow` | 从 `from` 元素边缘画箭头指向 `to` 元素边缘 |
  | `label` | 在元素某一边（top/bottom/left/right）写标注文字，自动避让视口边缘 |
  | `zoom` | 把元素画面放大（1-3 倍）截出来贴在旁边，自动选有空位的一侧 |
  | `scroll_to` | 滚动到元素（center/start/end） |
  | `clear_marks` / `undo_mark` | 清空 / 撤销 |
  | `take_screenshot` | 让 AI 再看一眼当前页面（含标注） |

- **截图自检闭环**：每次绘制或滚动后，扩展自动 `captureVisibleTab` 截下「页面 + 蒙版」合成画面 → 缩成 ≤1280px 的 JPEG 作为图像消息回传给模型 → 模型看效果、决定继续还是收尾。最多 12 步。
- **流式对话 + 标准 tool block**：模型回复 `stream: true` 逐字渲染（`reasoning_content` 思考折叠块 + 正文 markdown）；一轮里的连续工具调用折成「N 个工具调用」工具组，展开后每个 tool block 显示名称、状态、参数摘要、结果摘要，点开看 args/result 原文。
- **隐私**：API Key 只存本机 `chrome.storage.local`，请求由扩展 side panel 页面直接发出，不经过任何第三方服务器。

## 安装

1. 打开 `chrome://extensions`，右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选这个 `ezbrowser` 目录（或使用 `npm run pack` 生成的 zip 解压后的目录）。
3. 点击工具栏里的 ezbrowser 图标 → 右侧打开原生侧边栏（需要 Chrome 114+）。
4. 首次打开会弹出设置：填 API Key（默认 Base URL `https://api.deepseek.com/v1`，默认模型 `deepseek-chat`）。想让它「看」截图，请用支持视觉的模型。

## 使用

- 点扩展图标：开侧边栏（每个 tab 一个独立的侧边栏 Agent 窗口）。
- 在侧边栏直接提问：如「帮我登录这个网站」「圈出这个页面的重点并说明」。
- 底部工具栏：左侧是上下文窗口用量（圆环 + 已用 / 窗口，点击可改窗口大小）；右侧是当前模型（点击打开设置）；顶栏按钮：新对话（清空上下文与蒙版）/ 设置。
- Agent 执行期间页面被蒙版锁住：带按钮的步骤点按钮继续，纯指引步骤跟着高亮看即可。

## 开发

需要 Node 20+（仅用于自检与打包，扩展本身零依赖）。

```bash
npm run check   # 所有 JS 语法检查 + manifest 引用文件校验
npm run pack    # 生成 dist/ezbrowser-v<version>.zip（可直接解压加载 / 提交商店）
```

本地调试引导层：浏览器直接打开 `dev/harness.html`（file:// 即可，无需装扩展），
页面暴露 `runGuide(steps)` / `window.__guideResult` / `indexInfo()`。

详细设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

讲解图（手绘风格 SVG，矢量）：

- 整体架构：[docs/assets/architecture.svg](docs/assets/architecture.svg)
- Agent Loop：[docs/assets/agent-loop.svg](docs/assets/agent-loop.svg)
- guide 步骤线生命周期：[docs/assets/guide-lifecycle.svg](docs/assets/guide-lifecycle.svg)
- 工具地图：[docs/assets/tools-map.svg](docs/assets/tools-map.svg)

## 目录

```
manifest.json            MV3 清单（permissions: storage, sidePanel, scripting；host_permissions: <all_urls>）
package.json             仅用于 npm run check / pack（扩展本身零依赖）

src/                     扩展源码（全部运行时代码）
  background.js          service worker：按 tab 绑定侧边栏 + captureVisibleTab 截图
  sidepanel.html/.js     原生侧边栏 UI + agent 循环 + 流式模型请求
  shared/tools-schema.js AI 工具 schema（sidepanel 与 content script 共用）
  content/
    dom.js              深查询（穿透 shadow DOM / 同源 iframe）、元素矩形、选择器生成
    mask.js             标注渲染层（canvas，文档坐标、绘制、动效循环）
    overlay.js          引导蒙版层（busy 遮罩 / 聚光挖洞 / 标签 / 共享点击按钮 / 变化观察）
    tools.js            工具执行器（guide / 选择器锚定、坐标实时测量、元素索引）
    main.js             内容脚本入口：初始化蒙版与引导层、响应侧边栏消息

assets/                  图标

dev/harness.html         本地测试页（模拟登录表单，可脚本调用 runGuide 验证引导流程）
docs/
  ARCHITECTURE.md        架构说明（消息协议、agent 循环、guide 生命周期、工具清单）
  assets/
    architecture.svg     手绘风格整体架构图
    agent-loop.svg       手绘风格 Agent Loop 讲解图
    guide-lifecycle.svg  手绘风格 guide 步骤线生命周期图
    tools-map.svg        手绘风格工具地图
scripts/
  check.mjs              语法检查 + manifest 校验
  pack.mjs               零依赖打包 zip → dist/
dist/                    打包产物（不入库）
.github/workflows/ci.yml CI：check + pack
CHANGELOG.md             版本记录
LICENSE / README.md
.editorconfig / .gitattributes / .gitignore
```

## 开发提示

- 坐标约定：所有工具都以 CSS 选择器为入参，`mask.js` 每次重绘（scroll 捕获阶段 + resize + ResizeObserver）现场用 `getBoundingClientRect()`（iframe 内元素叠加 frame 偏移）算出顶层视口坐标，所以标注始终钉在元素上；元素找不到时该项不画，不会错位到别处。
- `zoom` 裁切时按「截图实际像素 / 视口 CSS 像素」的比例换算，不依赖具体 DPR。
- 模型请求在 sidepanel 页面里直接 `fetch`（扩展页有 host_permissions，不受页面 CORS 限制），`stream: true` 读 SSE；模型不支持图片输入（400/422）时去掉图片重试一次并提示。
- 页面在扩展安装/重载之前就已经开着时没有 content script：sidepanel 发 `mp:info` 失败会用 `chrome.scripting.executeScript` 现场注入那 6 个文件再重试，不需要用户手动刷新。

## License

MIT
