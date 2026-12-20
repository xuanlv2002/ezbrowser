# ezbrowser

让 AI 在你的浏览器页面上「领着做」——常驻侧边栏的引导 Agent + 聚光蒙版 + 共享点击按钮。

Chrome MV3 扩展（Chrome 114+），纯前端、无后端，API Key 只存本地。

## 演示

<!-- 录制后把 gif 放到对应路径即可，建议宽度 ≤ 900px -->

| 引导登录 | 上传文件 | 页面标注 |
| :---: | :---: | :---: |
| ![引导登录](docs/assets/demo/guide.gif) | ![上传文件](docs/assets/demo/upload.gif) | ![页面标注](docs/assets/demo/annotate.gif) |

> 待补：`docs/assets/demo/guide.gif` / `upload.gif` / `annotate.gif`

## 它做什么

在侧边栏直接提问，比如「帮我登录这个网站」。Agent 先读页面、规划步骤线，再一步步演出：

- **聚光蒙版**：整页压暗，只给目标元素开一个洞，加一句标签和一个按钮。
- **共享点击**：点蒙版按钮 = 点真实元素本身；点完自动观察页面变化（DOM 变动 / URL 跳转）再走下一步。
- **四种步骤**：点击型、`input:true` 输入型（等用户填完再继续）、`manual:true` 手动型（上传/选文件等用户自己操作）、纯展示。
- **不断线**：页面整页跳转、点击打开新标签页，都会自动接管新页面继续规划。
- **随时退出**：蒙版右上角「退出引导」；停止 / 切 tab / 退出引导会在对话里留一条 `<end_reason>` 记录原因与时间。
- **静态标注**：`highlight` / `arrow` / `label` / `zoom`，选择器锚定、实时测量。

## 安装

1. 下载 [最新 Release](https://github.com/xuanlv2002/ezbrowser/releases) 的 zip 并解压（或 `git clone` 本仓库）。
2. 打开 `chrome://extensions`，开启右上角「开发者模式」→「加载已解压的扩展程序」→ 选解压后的目录。
3. 点工具栏 ezbrowser 图标打开侧边栏 → 设置里填 API Key（默认 DeepSeek，任何 OpenAI 兼容接口都行）。

## 开发

```bash
npm run check   # JS 语法检查 + manifest 校验
npm run pack    # 生成 dist/ezbrowser-v<version>.zip
```

- `dev/harness.html`：本地引导层测试页（`file://` 直接打开）。
- `dev/panel-mock.html`：mock 侧边栏（验证切 tab / 开新标签页 / DSML 等逻辑）。
- 详细设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。

## License

MIT
