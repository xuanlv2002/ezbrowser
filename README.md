# ezbrowser

> 让 AI 在你的浏览器页面上「领着做」——常驻侧边栏的引导 Agent + 聚光蒙版 + 共享点击按钮。

一个纯前端的 Chrome MV3 扩展，没有后端：一个窗口一个共享的侧边栏会话框（所有 tab 共用同一份会话历史）；Agent 操作当前激活的 tab——先读页面、规划一条步骤线，再用 `guide` 逐步演出：整页压暗、目标元素聚光开洞、文字标签、可选的按钮；点按钮 = 点真实元素本身（共享点击），点击后自动观察页面变化把结果回给 Agent，继续下一步。

```text
你：帮我登录这个网站
Agent → 先点亮「邮箱」输入框，说“先填邮箱”
你：点一下继续 → 点「登录」按钮 → 页面跳转 → Agent 在新页面继续下一步
```

## 亮点

- **`guide` 步骤线引导**：一次传入一条步骤线（先规划再执行），执行期间不用再请求模型——压暗 + 聚光开洞 + 标签 + 按钮逐步演出。四种步骤：`input:true` 输入型（聚焦输入框，等用户填完点确认，回传 `value`）；`manual:true` 手动型（上传/选文件等用户自己操作，不代点）；带 `button` 的点击型（共享点击 + 观察页面变化）；无按钮的纯指引。
- **共享点击**：蒙版上的按钮和页面里的真实元素绑定同一个点击；点完立刻用 MutationObserver + URL 轮询观察页面变化（260ms 静默 / 80ms 轮询 / 1.8s 硬超时），结果回传给 Agent 再走下一步。
- **不卡在「无按钮」上**：无按钮步骤画完立即返回、留在屏上；步骤线中间按文字长度停留阅读时间，最后一步留在屏上；**蒙版生命周期 = Agent 一次 run**，run 结束（最终回答 / 停止 / 切 tab）统一清掉。
- **思考期遮罩**：等模型思考时给页面叠一层「AI 正在思考」遮罩禁止点击，上一次画出的那步仍保留可见。
- **所有 tab 共用一个会话**：侧边栏按窗口共享（全局 `sidePanel.setOptions`，不绑 tab），会话历史存在 `chrome.storage.local`（`ezbrowser.session`）并在面板间同步；切 tab 不换会话，Agent 总是操作当前激活的 tab；切到别的 tab 就停掉正在跑的 Agent（历史保留，可在新 tab 继续聊）。
- **点击开新标签页也不断线**：点击（target=_blank / window.open）后原页面变后台 → content script 提前结束这一步（`hidden:true`）；扩展检测到新标签页并自动接管（切到新 tab、等加载完、重取页面信息、补一条 `<agent_status>`），Agent 在新标签页继续规划。
- **`<agent_status>`**：每次发言前自动插一条 user 角色消息，带当前页面（标题 / URL / 视口 / 视口内可交互元素紧凑索引），Agent 不用反复调 `list_elements`。
- **页面跳转不断线**：整页导航后消息通道会断（content script 被销毁）——自动等新页面加载、重取页面信息、补一条 `<agent_status>`，Agent 在新页面继续规划。
- **上下文窗口用量**：工具栏显示「圆环 + 已用 / 窗口」（按模型返回的 `usage` 实时刷新），70% / 90% 变色提醒，点击可改窗口大小。
- **流式对话 + 工具组**：`stream: true` 逐字渲染（含 `reasoning_content` 思考折叠块）；连续工具调用折成工具组，展开看每个调用的参数与结果原文。
- **CSS 选择器锚定**：所有绘制/点击按选择器实时测量位置，不猜像素；滚动、重排、侧边栏挤压自动跟随。

## 演示

![整体架构](docs/assets/architecture.svg)

| 图 | 说明 |
| --- | --- |
| [整体架构](docs/assets/architecture.svg) | 三个运行环境（sidepanel / content script / background）与消息通路 |
| [Agent Loop](docs/assets/agent-loop.svg) | runTurn 循环：准备 → 思考遮罩 → 调模型 → 执行工具 → 回看 → guide 特殊分支 → finally 清理 |
| [guide 步骤线生命周期](docs/assets/guide-lifecycle.svg) | 查元素 → 无按钮/有按钮 → 共享点击与观察 → 下一步 → 汇总返回 |
| [工具地图](docs/assets/tools-map.svg) | 三组工具（引导 / 静态标注 / 读页面）与「怎么选？」决策条 |

## 安装

1. 打开 `chrome://extensions`，右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选本目录 `ezbrowser`（或 `npm run pack` 生成的 zip 解压后的目录）。
3. 点击工具栏里的 ezbrowser 图标 → 右侧打开原生侧边栏（需要 Chrome 114+）。
4. 首次打开会弹出设置：填 API Key（默认 Base URL `https://api.deepseek.com/v1`，默认模型 `deepseek-chat`）。建议用支持视觉的模型，能把绘制结果回看截图。

## 使用

- 点扩展图标：开侧边栏（一个窗口一个共享会话框，切换 tab 不换会话）。
- 侧边栏直接提问：如「帮我登录这个网站」「圈出这个页面的重点并逐个说明」「把主要按钮都标出来」。
- 执行期间页面被蒙版锁住：带按钮的步骤点按钮继续（或直接点蒙版洞里高亮的真实元素）；纯指引步骤跟着高亮看即可。
- 底部工具栏：左侧是上下文窗口用量（圆环 + 已用 / 窗口，点击可改窗口大小）；右侧是当前模型（点击打开设置）。
- 顶栏按钮：新对话（清空上下文与蒙版）/ 设置。
- 任何时间点停止 / 切 tab / 点蒙版右上角「退出引导」：停掉正在跑的 Agent 并清掉蒙版（会话历史保留，对话记录里插入一条 `<end_reason>` 说明停止原因与时间）。
- 直接分发：`npm run pack` 生成的 `dist/ezbrowser-v<version>.zip` 发给别人，解压后按上面「安装」的 1~3 步加载即可。

## 工具

所有工具都以 **CSS 选择器** 定位，坐标由页面实时测量（iframe 内叠加 frame 偏移），模型不猜像素。

| 工具 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `guide` | `steps[]`：`selector`、`text?`、`button?`、`input?`、`manual?`、`dwell?` | `{ ok, steps[], message }` | **主力**：步骤线引导。`input:true` 阻塞等用户填写（回传 `value`）；`manual:true` 不代点、等用户自己操作后确认；带 `button` 阻塞等点击（共享点击 + 观察页面变化）；无按钮画完即返回 |
| `highlight` | `selector`、`color?`、`anim?`、`fill?`、`pad?` | `{ ok, drew:true, message }` | 圆角框圈出匹配元素（最多 10 个），自动滚到可见处 |
| `arrow` | `from`、`to`、`color?`、`anim?` | `{ ok, drew:true, message }` | 从 from 边缘指向 to 边缘 |
| `label` | `selector`、`text`、`side?`、`color?`、`size?`、`anim?` | `{ ok, drew:true, message }` | 元素旁写短字（≤16 字），自动避让视口边缘 |
| `zoom` | `selector`、`scale?`（1~3）、`side?` | `{ ok, drew:true, message }` | 把元素画面放大截出来贴旁边 |
| `scroll_to` | `selector`、`block?` | `{ ok, shot:true, message }` | 滚到元素（center / start / end） |
| `clear_marks` / `undo_mark` | —— | `{ ok, message }` | 清空 / 撤销最近一个标注 |
| `read_text` | `selector?`、`max?` | `{ ok, message }` | 读整页或某元素文本（含矩形） |
| `take_screenshot` | —— | `{ ok, shot:true, message }` | 拍一张当前页面（含蒙版） |
| `list_elements` | `filter?`、`max?` | `{ ok, message }` | 视口内可交互元素索引；`<agent_status>` 已带，一般不用再调 |

颜色：`red orange yellow green blue purple pink white black`；动效：`none / blink / pulse / dash`（仅 highlight、arrow）。
绘制类工具（`drew` / `shot`）执行完后自动附一张 `[自动截图]`（缩到 ≤1280px JPEG）给模型核对；最多 12 步。

## 开发

需要 Node 20+（仅用于自检与打包，扩展本身零依赖）。

```bash
npm run check   # 所有 JS 语法检查 + manifest 引用文件校验
npm run pack    # 生成 dist/ezbrowser-v<version>.zip（可直接解压加载 / 提交商店）
```

本地调试引导层：浏览器直接打开 `dev/harness.html`（file:// 即可，无需装扩展），
页面暴露 `runGuide(steps)` / `window.__guideResult` / `indexInfo()`。

详细设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（消息协议、Agent 循环、guide 生命周期、工具清单），版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## 项目结构

```
manifest.json            MV3 清单（permissions: storage, sidePanel, scripting；host_permissions: <all_urls>）
package.json             仅用于 npm run check / pack（扩展本身零依赖）

src/                     扩展源码（全部运行时代码）
  background.js          service worker：全局共享 sidePanel（一个窗口一个会话）+ captureVisibleTab 截图
  sidepanel.html/.js     原生侧边栏 UI + agent 循环（runTurn）+ 流式模型请求 + 上下文用量
  shared/
    tools-schema.js      AI 工具 schema（sidepanel 与 content script 共用）
  content/
    dom.js               深查询（穿透 shadow DOM / 同源 iframe）、元素矩形、选择器生成
    mask.js              静态标注渲染层（canvas，pointer-events:none，动效循环）
    overlay.js           引导蒙版层（busy 遮罩 / 聚光挖洞 / 标签 / 共享点击按钮 / 变化观察）
    tools.js             工具执行器（guide / 选择器锚定、坐标实时测量、元素索引）
    main.js              内容脚本入口：初始化蒙版与引导层、响应侧边栏消息

assets/                  图标（icon16 / 48 / 128）
dev/harness.html         本地测试页（模拟登录表单，可脚本调用 runGuide 验证引导流程）
docs/
  ARCHITECTURE.md        架构说明（消息协议、agent 循环、guide 生命周期、工具清单）
  assets/
    architecture.svg     整体架构
    agent-loop.svg       Agent Loop
    guide-lifecycle.svg  guide 步骤线生命周期
    tools-map.svg        工具地图
scripts/
  check.mjs              语法检查 + manifest 校验
  pack.mjs               零依赖打包 zip → dist/
dist/                    打包产物（不入库）
.github/workflows/ci.yml CI：check + pack
CHANGELOG.md             版本记录
LICENSE / README.md
.editorconfig / .gitattributes / .gitignore
```

## 数据与隐私

- API Key、模型、Base URL、上下文窗口大小只存在本机 `chrome.storage.local`；模型请求由扩展 sidepanel 页面直接发出，不经过任何第三方服务器。
- 页面操作全部在本地 content script 里完成；截图只用于回传给模型核对绘制结果。

## License

MIT
