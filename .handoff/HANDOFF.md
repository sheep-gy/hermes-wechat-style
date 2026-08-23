用户（老板）让你接手以下工作，请读完这篇说明后等待老板在聊天里发话，不要擅自开始动手：

# 任务：Hermes 桌面版「微信风」聊天界面插件

老板之前和默认 agent（Hermes）一起开发了一个 Hermes 桌面版插件：把聊天窗口变成微信桌面版样式（自己的消息在右边绿色气泡+头像名字，agent 消息在左边白色气泡+头像名字，图片附件同样处理），支持右键设置头像/名字/气泡宽度，并已做成可发布 GitHub 的仓库。

## 当前状态
- 插件本体：`C:\Users\Administrator\AppData\Local\hermes\desktop-plugins\wechat-skin\plugin.js`（正在运行，老板已验收基本功能）
- GitHub 发布仓库：`D:\hermes\wechat-skin-release\`（含 README.md、LICENSE、wechat-skin/plugin.js，已 git init + 多次提交）
- 完整对话记录（271 条消息，原始上下文）：`D:\hermes\wechat-skin-release\.handoff\20260823_155048_0e0e4b-create-wechat-style-chat-interface-plugin-with-avatars-and-n.md`

## 已实现功能
1. 微信风格界面：用户消息右侧绿色气泡、agent 左侧白色气泡，双方头像+名字显示
2. 图片/附件消息右侧对齐、同款气泡样式
3. 气泡宽度自适应（短消息自动收窄，max-width 默认 85%）
4. 右键状态栏「💬 微信风」按钮 → 设置弹窗（双方头像上传/移除、名字修改、气泡宽度滑块 40%~95%）
5. Agent 头像/名字默认跟随当前会话所属 agent（focusedSessionProfile 响应式解析）
6. 会话列表栏行内注入 agent 圆形头像（MutationObserver + profiles.get_asset）

## 关键技术点（踩过的坑）
- 用户消息的图片附件是 `StickyHumanMessageContainer` 用 Fragment 渲染的「气泡兄弟节点」，必须用兄弟选择器 `[data-role="user"] + div:not([data-role])` 定位
- 用户气泡根节点自带 `position: sticky` + 负边距 + 背景色，要 `position: relative !important` 清掉，否则消息"钉"在顶部
- 不能用宽泛的 `[data-slot^="aui_"]` 选择器（会误伤气泡内文字容器导致文字走样）
- agent 身份要跟随 `host.state.focusedSessionProfile`（响应式 useValue），不能用 `host.state.profile`（那是 gateway 主 profile 不随 tab 焦点变）
- SDK 导入只允许 `@hermes/plugin-sdk`、`react`、`react/jsx-runtime`；UI 用 jsx() 调用不用 JSX 语法；Dialog/Button/Input/Tip 等组件可直接导入

## 接下来老板可能的诉求（他没明说，你等他说）
他提到想"把会话转给你继续"，可能会让你：
- 完善插件或修 bug
- 更新 README（比如补上气泡宽度调节、会话列表头像的说明）
- 帮他推 GitHub（本机没装 gh CLI）

先读 `D:\hermes\wechat-skin-release\` 里的文件了解全貌，等老板指示。