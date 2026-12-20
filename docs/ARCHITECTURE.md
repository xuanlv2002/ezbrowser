# 架构

ezbrowser 是一个纯前端的 Chrome MV3 扩展，没有后端：模型请求由侧边栏页面直接 `fetch`（扩展页有 `host_permissions`），页面操作在 content script 里完成，截图由 background 调 `chrome.tabs.captureVisibleTab`。

## 三个运行环境

```
┌─────────────────────────┐   chrome.runtime / tabs.sendMessage   ┌──────────────────────────┐
│ sidepanel.html + .js    │ ───────────────────────────────────▶ │ content script (每个页面)  │
│  agent 循环 / 模型请求   │ ◀─────────────────────────────────── │ dom / mask / overlay /    │
│  会话历史 / 设置         │                                      │ tools / main              │
└───────────┬─────────────┘                                      └──────────────────────────┘
            │ chrome.runtime.sendMessage
            ▼
┌─────────────────────────┐
│ background.js           │  按 tab 绑定 sidePanel；mp:capture → captureVisibleTab
└─────────────────────────┘
```

- **background.js（service worker）**：`chrome.sidePanel.setOptions({ tabId, path, enabled })` 给每个 tab 绑定一个独立的侧边栏（= 一个 tab 一个 Agent 窗口）；处理 `mp:capture` 截图消息。
- **sidepanel.js**：agent 循环（`runTurn`）、流式模型请求（SSE）、对话 UI、设置。每个侧边栏记下自己的 `tabId`，监听 `chrome.tabs.onActivated`：切走 tab → 停止本页正在跑的一轮（通知 content 取消 + 清蒙版）。
- **content script**：五个文件按顺序注入：
  1. `shared/tools-schema.js`：工具 schema（与 sidepanel 共用）
  2. `content/dom.js`：深查询（穿透 shadow DOM / 同源 iframe）、`absRect`、`selectorOf`
  3. `content/mask.js`：静态标注层（canvas，`pointer-events:none`）
  4. `content/overlay.js`：引导蒙版层（DOM + CSS，busy 遮罩 / 聚光挖洞 / 标签 / 共享点击按钮 / 点击后变化观察）
  5. `content/tools.js`：工具执行器（`guide` 与静态标注、元素收集与索引）
  6. `content/main.js`：入口，初始化 + 消息路由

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

```
用户发言
  ├─ mp:info            拿当前页面（含视口元素索引）
  ├─ mp:clear           清掉上一次的蒙版
  ├─ push <agent_status> (user)   把页面交底给模型
  └─ 循环 step = 0..MAX_STEPS-1
       ├─ mp:busy(true)  遮罩
       ├─ callModel()    流式请求，返回 tool_calls
       ├─ 无工具调用 → 结束
       ├─ 依次执行工具（mp:run）
       │    └─ guide 返回 navigated / 失败 / 取消 → 断开后续工具调用
       │         · navigated：等 URL 生效 → 等页面 complete → 重取 mp:info → 补一条 <agent_status>
       │         · 失败 / 取消：把结果回给模型让它继续（不是结束 run）
       ├─ 需要回看 → sleep → capturePage() → 附 [自动截图] user 消息
       └─ 继续下一轮模型调用
  finally: mp:clear（生命周期 = 一次 run）
```

## guide 步骤线

`guide({ steps: [{ selector, text?, button? }] })`

```
for step in steps:
  runStep:
    selector 找不到 / 不可见 → { ok:false, error }  → break
    无 button → showStep(无按钮)，立即返回 { drawn:true }（不阻塞）
                · 步骤线中间：按文字长度停留阅读时间（max(1600, 600 + 110×字数) ms，可用 step.dwell 覆盖）再进下一步（下一步 showStep 替换）
                · 最后一步：留在屏幕上，结果标记 stayed:true
    有 button → showStep(有按钮)，等点击：
                · 点蒙版按钮 → el.click()（共享点击）
                · 或用户直接点洞里的真实元素
                → 开始观察：MutationObserver（忽略自己 UI 的变动）
                             + URL 轮询 + 硬超时 1800ms
                → DOM 稳定 260ms 后 resolve { clicked:true, via, changed, urlChanged, url, title }
  break on !ok
```

- 同一时刻屏幕上只有一步（`showStep` 开头 `clearStep`，替换而不是叠加）。
- 蒙版 DOM：`#maskpilot-ui`（全屏、`pointer-events:none`）内：dim、spot（`box-shadow: 0 0 0 9999px rgba(6,8,12,.52)` 挖洞）、四个 blocker（洞外拦截点击/滚轮，点空白抖动按钮）、tipbox（文字 + 按钮，自动避让视口边缘）。
- 目标元素的位置用 `requestAnimationFrame` 跟随（滚动、重排）。

## 工具清单（`shared/tools-schema.js`）

- `guide`：步骤线引导（见上）
- `list_elements`：视口内可交互元素（与 `<agent_status>` 的索引共用 `collect()`）
- `read_text`、`highlight`、`arrow`、`label`、`zoom`、`scroll_to`、`clear_marks`、`undo_mark`、`take_screenshot`

## 模型与设置

- 设置存 `chrome.storage.local`，key 仍为 `maskpilot`（兼容历史配置）。字段：`baseUrl` / `apiKey` / `model` / `contextWindow`（默认 128000，仅用于用量显示）。
- 上下文用量：请求带 `stream_options: { include_usage: true }`，流末尾的 `usage`（prompt + completion）刷新工具栏的圆环 + `已用 / 窗口`；新对话归零。
- 默认 Base URL `https://api.deepseek.com/v1`，模型 `deepseek-chat`；`stream: true` 读 SSE，兼容 `reasoning_content`。
- 模型不接受图片（400/422）时去掉图片重试一次并提示。

## 本地测试

`dev/harness.html` 是一个登录表单测试页，直接以 `file://` 打开即可（无需装扩展）。它加载 content 脚本并在 `window` 上暴露：

- `runGuide(steps)`：触发一条步骤线（返回 `'started'`；结果看 `window.__guideResult` / `window.__guideRunning`）
- `indexInfo()`：看当前视口的元素索引
