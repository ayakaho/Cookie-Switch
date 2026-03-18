<div align="center">

<img src="icons/icon128.png" width="72" alt="Cookie Switch" />

# Cookie Switch

在浏览器中直接管理、备份和还原任意网站的 Cookie 与会话状态。<br/>
Manage, back up, and restore cookies and session states for any website — right from your browser.

[![License: MIT](https://img.shields.io/badge/License-MIT-black?style=flat-square)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-black?style=flat-square)](https://developer.chrome.com/docs/extensions/mv3/intro/)

</div>

---

## 解决什么问题

网站的登录状态、偏好设置、购物车内容通常都存在 Cookie 里。Cookie Switch 让你可以随时对当前页面的 Cookie 做快照，在需要时一键还原——无论是切换测试环境、回退到某个已知可用的会话，还是在重装系统前把登录状态备份到文件，都只需要几下点击。

## 功能

- **Cookies** — 查看、搜索、展开字段详情、编辑、新增、删除当前域名的实时 Cookie
- **Profiles** — 将当前 Cookie 保存为命名快照，随时一键加载还原
- **Storage** — 全局视图，管理所有域名下保存的快照
- **导出** — 支持 JSON、Netscape/cURL 格式、Cookie 请求头字符串（复制到剪贴板）
- **导入** — 从 JSON 文件还原 Cookie 或快照

## 安装

1. 克隆本仓库
2. 打开 `chrome://extensions/`，启用右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择 `cookie-switch/` 目录

## 使用示例

```
# 备份当前会话
1. 打开 Cookie Switch → Profiles → 输入快照名称 → 点击 Save

# 切换到另一个会话状态
2. 选择任意已保存的快照 → Load

# 清空当前 Cookie（回到未登录状态）
3. 切换到 Cookies 标签页 → 清空全部
```

## 隐私

无任何网络请求，所有数据仅保存在本地 `chrome.storage.local`，无埋点、无遥测。

> ⚠️ 导出的 JSON 文件包含原始会话 Cookie，请像对待密码一样妥善保管，不要提交到版本控制。

## License

[MIT](LICENSE)
