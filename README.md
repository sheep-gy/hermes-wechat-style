# 💬 hermes-wechat-style

> Hermes 桌面版微信风格聊天皮肤 · WeChat-style chat skin for Hermes Desktop

一个轻量 Hermes 桌面插件，一键把聊天窗口变成**微信桌面版**的样子：

- **你的消息在右**（绿色气泡 + 右侧头像 + 名字）
- **Agent 的消息在左**（白色气泡 + 左侧头像 + 名字）
- 头像、名字、气泡宽度、时间戳、词元消耗……全部可在**右键设置**里自定义
- **每个 Agent 独立记住自己的头像/名字**，切换 Agent 自动跟随

纯 CSS 注入 + 官方插件 SDK，**不改任何 Hermes 源码**，升级安全、热重载即改即用。

---

## ✨ 功能一览

| 功能 | 说明 |
|---|---|
| 💬 一键开关 | 状态栏「💬 微信风」按钮，左键开/关，右键设置 |
| 🎭 双侧头像名字 | 你（右）+ Agent（左），各自可上传头像、改名 |
| 🔀 按 Agent 记忆 | **每个 Agent 独立保存**自己的头像/名字配置，切换自动跟随 |
| ⏱ 时间戳 | 气泡下方显示 `HH:MM:SS → HH:MM:SS`，可开关 |
| 🧮 词元消耗 | 状态栏显示当前模型 + 会话 Tokens 用量，可开关 |
| 📋 一键复制 | 每条消息气泡下方「⧉ 复制」标签，点击复制该气泡全文 |
| 📐 气泡宽度 | 40%–95% 滑块，长消息更宽、短消息自动收窄（默认 85%） |

## 📸 效果

| 你（右侧） | Agent（左侧） |
|---|---|
| 绿色气泡 `#95EC69`，右侧头像「我的名字」 | 白色气泡，左侧 Agent 头像 + 名字 |
| 消息靠右，图片/附件也靠右 | 流式回复、代码块、工具调用原生渲染 |
| 头像默认绿色「我」字块，可上传 | 头像默认 Agent 真实头像，可上传 |

## 🚀 安装

1. 找到 Hermes 插件目录：
   - Windows：`C:\Users\<用户名>\AppData\Local\hermes\desktop-plugins\`
   - macOS/Linux：`~/.hermes/desktop-plugins/`
   - 或打开 Hermes → 设置 → 插件，查看插件目录路径
2. 把本仓库的 `wechat-skin/` 文件夹整个放进 `desktop-plugins/`：

   ```
   desktop-plugins/
   └── wechat-skin/
       └── plugin.js
   ```

3. 按 `Ctrl/Cmd + K` → **Reload desktop plugins**
4. 点击右下角「💬 微信风」开启；再点一下恢复默认界面

## ⚙️ 使用

| 操作 | 方法 |
|---|---|
| 开启/关闭微信风 | 左键点击右下角「💬 微信风」 |
| 打开设置 | **右键**点击「💬 微信风」 |
| 我的头像/名字 | 设置 → 我：上传头像、改名 |
| Agent 头像/名字 | 设置 → Agent：上传头像、改名 |
| 当前 Agent 自定义 | 开关：开 = 用自定义头像/名字；关 = 跟随 Agent 真实身份（每个 Agent 独立记忆） |
| 显示时间戳 | 设置 → 显示 → 显示时间戳（气泡下方 `HH:MM:SS`） |
| 显示词元消耗 | 设置 → 显示 → 显示词元消耗（状态栏徽章） |
| 气泡最大宽度 | 设置 → 拖动滑块（40%–95%，默认 85%） |
| 点击复制消息 | 气泡下方「⧉ 复制」标签 |

> 所有设置保存在本机，不会写入 Agent 配置；每个 Agent 的头像/名字独立保存。

## 🛠 技术说明

- **纯 CSS 注入**：插件注入一个 `<style>` 标签，通过 `data-role` / `data-slot` 精准选中消息节点，零源码改动，卸载 = 删文件夹。
- **零 DOM 篡改**：头像/名字/时间用 CSS 自定义属性（`content:` / `background-image:` / `--wechat-ts`）实现，不创建、移动、删除任何 React 节点——**不会导致消息列表崩溃**。
- **Agent 身份跟随**：订阅 `focusedSessionOwner` / `focusedSessionProfile` / `profile` 原子，切换 Agent 或会话即重新解析该 Agent 的头像（`profiles.get_asset`）与名字（`profiles.list`）。
- **按 Agent 记忆**：`ai.byAgent.{profile}.{name,avatar,follow}` 分组存储，互不干扰。
- **只读时间戳规范器**：插件自己读取消息节点上的 `datetime` 属性，格式化为 `HH:MM:SS` 写入 CSS 变量渲染，**完全不依赖客户端的 `display.timestamps` 开关，也不改用户的 config.yaml**。
- **性能**：只观察会话容器（`aui_thread-viewport`）的增量节点，rAF 合并 + 单帧预算上限。长会话流式开销较 v1 全文档轮询下降约 **43 倍**（300 条消息实测 296.5ms → 6.9ms）。

## 📋 目录结构

```
wechat-skin/
├── plugin.js          # 插件本体（单文件，无需构建）
├── README.md          # 本说明
└── LICENSE            # MIT
```

## ❓ 常见问题

**Q: 开启后没效果？**
A: 按 `Ctrl/Cmd + K` → **Reload desktop plugins**；确认「💬 微信风」按钮高亮。

**Q: 切换 Agent 后头像/名字没变？**
A: 确认设置里「当前 Agent 自定义」为**关闭**状态（= 跟随真实身份）。若仍不变，重启一次桌面端。

**Q: 时间戳没显示？**
A: 确认设置里「显示时间戳」开启。插件自己读消息节点的 `datetime` 自主渲染，不需要改任何客户端配置；若某条旧消息没有 `datetime` 属性，则不显示（正常）。

**Q: 气泡宽度设了但没生效 / 新会话里变回默认？**
A: 已在 v2.2 修复。旧版在某些情况下会生成非法 CSS 值（`max-width: undefined%`），浏览器会静默丢弃整条声明，气泡就回到默认宽。现已统一走 `sanitizeWidth()` 收敛，任何脏数据都不会再导致失效。若仍异常，`Ctrl/Cmd + K` 重载插件。

**Q: 只有 2 个字的短消息也换行（一个字一行）？**
A: 已在 v2.4 修复。新版 Portal 界面（`data-shell="portal"`）给气泡外层加了 `width: fit-content`，会按「最小内容宽度」收缩；气泡文本又带 `overflow-wrap: anywhere`，最小宽度就是 1 个字，所以 2 字消息也被折成 2 行。插件现在把外层还原为 `width: 100%`（与 classic 界面一致），气泡自己的宽度设置才能生效。

**Q: 升级 Hermes 后样式会坏吗？**
A: 大概率不会，但不保证。插件只覆盖 `data-role` / `data-slot` 样式与只读观察，不改核心逻辑；但如果客户端大改 DOM 结构或新增覆盖规则（v2.4 就是新版 Portal 界面给气泡外层加了 `width: fit-content` 导致的），仍可能需要适配。遇到样式异常先 `Ctrl/Cmd + K` 重载插件。

**Q: 头像尺寸？**
A: 上传图片自动缩放（最长边约 160px）转 PNG data URL 保存，流畅且省空间。

**Q: 会崩聊天列表吗？**
A: 不会。插件不创建/移动/删除 React 节点，只写样式与 CSS 变量（复制按钮也是 CSS 伪元素 + 事件委托）。

## 📄 License

MIT