# ezbrowser

**让 AI 在浏览器页面上「领着做」。**

一个 Chrome 扩展：常驻侧边栏，把「下一步点哪」用聚光蒙版画出来，你点一下就走下一步。

## 演示

<!-- GIF 放到 docs/assets/demo/ 下，文件名见该目录 README.md -->

**在博客园发一篇博客**
写标题 → 正文 → 加标签 → 勾选发布 → 提交，一路带着走

![在博客园发一篇博客](docs/assets/demo/blog.gif)

**在 GitHub 上创建一个项目**
新建仓库 → 仓库名 → 描述 → 公开/私有 → Create repository

![在 GitHub 上创建一个项目](docs/assets/demo/github-create.gif)

**提交一次代码 merge**
提 PR → 写标题 → 填写变更 → Create pull request → Merge

![提交一次代码 merge](docs/assets/demo/merge.gif)

## 怎么用

1. 在侧边栏问：*「帮我登录这个网站」*
2. 页面上整页压暗，目标元素亮起来，带一句提示和一个按钮
3. 你点按钮 —— 就等于点了真实元素本身，AI 看到结果再走下一步
4. 填输入框、上传文件也都能等你做完再继续

随时点右上角「退出引导」或切走标签页，立刻停手。

## 安装

1. 下载 [Releases](https://github.com/xuanlv2002/ezbrowser/releases) 里的 zip 解压（或 `git clone`）
2. `chrome://extensions` → 开发者模式 → 加载已解压的扩展程序
3. 点图标开侧边栏，填 API Key（默认 DeepSeek，任何 OpenAI 兼容接口都行）

## 开发

```bash
npm run check   # 语法 + manifest 校验
npm run pack    # 打包 dist/ezbrowser-v<version>.zip
```

设计细节：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · 版本记录：[CHANGELOG.md](CHANGELOG.md) · MIT
