# 贡献指南

欢迎提交 Issue 或 PR，请阅读以下说明后再开始。

---

## 开发环境

Cookie Switch 无需任何构建步骤，没有 `npm install`，没有打包器。

1. 克隆仓库
   ```bash
   git clone https://github.com/ayakaho/cookie-switch.git
   ```
2. 打开 `chrome://extensions/`，启用**开发者模式**
3. 点击**加载已解压的扩展程序**，选择项目目录
4. 修改源文件后，在扩展卡片上点击 ↺ 刷新即可生效

---

## 项目结构

```
cookie-switch/
├── manifest.json   # 扩展配置（Manifest V3）
├── background.js   # Service Worker，所有 chrome.cookies API 调用
├── popup.html      # 弹窗 HTML 结构
├── popup.js        # 所有 UI 逻辑
├── styles.css      # 暗色主题样式
└── icons/          # SVG 源文件 + 各尺寸 PNG
```

---

## 编码规范

- 每个 JS 文件顶部加 `'use strict'`
- 公共函数使用 JSDoc 标注 `@param` 和 `@returns`
- 事件处理函数命名为 `on<动作>`，如 `onSaveProfile`
- DOM 构建函数命名为 `build<组件>`，如 `buildCookieRow`
- 初始化函数命名为 `init<模块>`，如 `initTabs`

---

## 提交规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：

```
feat: 新增键盘快捷键保存快照
fix: 修复非安全域名下 httpOnly Cookie 无法还原的问题
docs: 更新 README 安装说明
refactor: 提取 Cookie 序列化逻辑为独立函数
chore: 更新 manifest 版本号至 1.1.0
```

---

## 报告 Bug

请使用 Issue 模板，说明：
- Chrome 版本、操作系统
- 复现步骤（具体到哪个网站、哪个操作）
- 预期行为 vs 实际行为
- 背景页 Console 报错（`chrome://extensions/` → Cookie Switch → 检查 Service Worker）
