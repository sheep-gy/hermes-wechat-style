# 💬 Hermes 微信聊天界面风格插件（WeChat Skin）

一键把 Hermes 桌面版聊天窗口变成 **微信桌面版的样式**：
- **你的消息在右边**（绿色气泡 + 右侧头像 + 名字）
- **AI 的消息在左边**（白色气泡 + 左侧头像 + 名字）
- 双方头像、名字**均可自定义**：右键点击右下角「💬 微信」按钮打开设置，上传头像、修改名字；AI 侧默认使用 Agent 自身的头像和名字（自动读取 profiles）。

纯 CSS 覆盖 + 设置面板，**不改任何 Hermes 源码，升级/更新安全**，热重载即改即用。

---

## ✨ 效果

| 你（右侧） | Agent（左侧） |
|---|---|
| 绿色气泡 `#95EC69`，右侧绿色头像 | 白色气泡，左侧蓝色头像 |
| 名字显示在头像上方（默认「我」） | 名字显示在头像上方（默认 Agent 名字） |
| 头像：默认绿色「我」字块，可上传图片 | 头像：默认 Agent 头像，可上传图片 |
| 图片/附件消息也靠右、同款绿色气泡样式 | 支持流式回复、代码块、工具调用等原生渲染 |

## 🚀 安装

1. 找到 Hermes 的插件目录：
   - 默认：`C:\Users\<用户名>\AppData\Local\hermes\desktop-plugins\`（Windows）
   - 或 `~/.hermes/desktop-plugins/`（macOS/Linux）
   - 不确定就打开 Hermes → **设置 → 插件**，里面显示插件文件夹路径
2. 把本仓库的 `wechat-skin` 文件夹整个放进 `desktop-plugins/` 目录：

   ```
   desktop-plugins/
   └── wechat-skin/
       └── plugin.js
   ```

3. 在 Hermes 里按 `Ctrl/Cmd + K` → **Reload desktop plugins**
4. 点击右下角状态栏的 **「💬 微信」** 按钮开启；再点一下恢复默认界面
5. （可选）**右键**点击该按钮 → 打开设置，上传双方头像、修改名字

## ⚙️ 使用

| 操作 | 方法 |
|---|---|
| 开启/关闭微信样式 | 左键点击右下角「💬 微信」按钮 |
| 设置头像和名字 | **右键**点击「💬 微信」按钮 |
| 我的头像 | 默认绿色「我」字块，设置里可上传图片替换 |
| Agent 头像 | 默认自动读取 Agent 真实头像，可上传图片替换 |
| 我的名字 | 默认「我」，可改 |
| Agent 名字 | 默认 Agent 真实名字，可改 |
| 头像图片 | 支持常见图片格式，自动压缩到 160px 内，仅存本机 |

> 设置保存在本机（插件自己的 storage 命名空间），不会写入 Agent 配置。

## 🛠 技术说明

- **纯 CSS 注入**：插件向页面注入一个 `<style>` 标签，通过 `data-role` / `data-slot` 属性精准选中消息节点，不触碰应用源码。卸载 = 删掉文件夹。
- **头像/名字**：通过 CSS 自定义属性（`content:` + `background-image:`）注入，无 DOM 篡改。
- **Agent 身份**：通过 `profiles.list` + `profiles.get_asset` 读取当前 Agent 的名字与头像。
- **兼容性**：基于 Hermes 桌面版 assistant-ui 消息结构的稳定 `data-slot` 属性，跨版本稳定。

## 📋 目录结构

```
wechat-skin/
├── plugin.js          # 插件本体（一个文件，无需构建）
├── README.md          # 本说明
└── LICENSE            # MIT
```

## ❓ 常见问题

**Q: 开启后没效果？**  
A: 先确认插件已加载：`Ctrl/Cmd + K` → **Reload desktop plugins**；再看右下角「💬 微信」按钮是否高亮。

**Q: 升级 Hermes 后样式会坏吗？**  
A: 不会。插件只覆盖消息的 `data-role` / `data-slot` 样式，与核心代码无关；Hermes 升级后如果样式有轻微偏差，重新加载插件即可（该属性结构在 assistant-ui 中长期稳定）。

**Q: 头像尺寸？**  
A: 上传的图片会被自动缩放（最长边 160px）并转成 PNG 数据保存，保证界面流畅、存储小巧。

## 📄 License

MIT © 2026