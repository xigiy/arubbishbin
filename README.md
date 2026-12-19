# Mot-AI-Bot · AstrBot 扩展版（脱敏分享版）

本项目包含两个 Tampermonkey（油猴）脚本，均通过 **AstrBot 官方 HTTP API** 对接后端 AI 能力。
前后两个版本均已脱敏，不含任何作者信息与 API Key。

## 版本说明

| 文件 | 用途 |
|---|---|
| `mot-ai-bot.astrbot.pt-preset.user.js` | **PT 预设版**：预置 PonyTown 的页面选择器、触发词与动作工具，适合在 PonyTown 使用 |
| `mot-ai-bot.astrbot.generic.user.js` | **通用版**：去除所有游戏平台专属功能，页面选择器与触发词均为占位符，适合任意网页聊天场景 |

两个版本共享相同的核心能力：SSE 非流式解析、Markdown 清洗、强制分页、防循环、认人（按人隔离上下文）、悬浮控制面板、配置持久化等。

## 使用前准备（两个版本都要做）

### 1. 准备 AstrBot

- 部署 AstrBot（本地或服务器均可），确认版本 ≥ v4.18.0（推荐 v4.30+）。
- 在 WebUI → 设置 → OpenAPI 创建 API Key：
  - 至少勾选 `chat` scope（对话必需）。
  - 若要在悬浮窗“Astr配置”页读取/修改配置，还需勾选对应 scope（如 `config` / `persona` / `provider` / `bot` / `plugin` 等）。
  - Key 形如 `abk_xxx`。

- 官方 HTTP API 文档：
  - 中文文档：https://docs.astrbot.app/dev/openapi.html
  - Scope 与接口对照：https://docs.astrbot.app/dev/openapi-scopes.html
  - 交互式 API 文档：本地 `http://localhost:6185/api/v1/docs`（或 `https://docs.astrbot.app/scalar.html`）

### 2. 安装脚本

1. 浏览器安装 Tampermonkey 扩展。
2. 从本仓库复制对应版本的 `.user.js` 全部内容。
3. Tampermonkey → 管理面板 → 添加新脚本 → 全选删除默认内容 → 粘贴 → 保存。
4. 刷新目标网页，右下角出现 🤖 悬浮球即表示加载成功。

### 3. 填写配置（脚本顶部配置区，或悬浮窗「配置」页）

两个版本都必填：

| 配置项 | 说明 |
|---|---|
| `ASTRBOT_API_KEY` | 填你自己的 `abk_` Key |
| `BOT_NAME` | 机器人账号名（网页里显示的完整用户名，需带对应符号；填错会导致无法过滤自身消息） |
| `ADMIN_USERS` | 管理员用户名列表（精确匹配） |

配置改一次会自动保存到浏览器本地，刷新/重开无需重复填写。悬浮窗「配置」页底部的「恢复默认配置」可还原。

## PT 预设版专用说明

- 已预置 PonyTown 的 `@match`（仅 pony.town 域名生效）、页面选择器、触发词（`@ab` / `@astrbot`，自测 `@ab_test`）、以及动作/表情/骰子伪工具。
- 必填项同上（Key / 机器人名 / 管理员），其余保持默认即可。
- 触发聊天：消息含 `@ab` 或 `@astrbot`（大小写不敏感）；自测用 `@ab_test`。
- 命令格式：`<触发词> #命令名`，如 `@ab #persona`、`@ab #sid`。裸 `#命令` 会被忽略（防误触发）。
- 悬浮窗「Astr配置」页可拉取/编辑/保存 AstrBot 配置（需 Key 有对应 scope），带 Diff 对比与历史回溯。

## 通用版专用说明

通用版删除了 PonyTown 专属功能（伪工具、气泡段、Rejoined 检测），需按你的目标网页自行设置：

| 配置项 | 说明 |
|---|---|
| `MESSAGE_CONTAINER_SELECTOR` | 消息列表容器选择器 |
| `MESSAGE_CONFIG.nodeSelector / senderSelector / contentSelector` | 单条消息节点、发言人、正文的选择器 |
| `INPUT_SELECTOR` / `SEND_BUTTON_SELECTOR` | 输入框与发送按钮选择器 |
| `TRIGGER_WORDS` | 触发词（默认 `@bot`） |
| `SELF_TEST_TRIGGER_WORDS` | 自测触发词（默认 `@test`） |

在目标网页按 F12 查看 DOM，把上述选择器改成实际值。其余配置与 PT 版一致。

## 悬浮窗面板功能

点击右下角 🤖（或按 `Alt+Q`）打开，含以下标签页：

- **日志**：实时运行日志，按级别配色
- **配置**：所有开关 + 文本/数字/数组配置，改完自动保存
- **会话**：按人隔离的会话记忆，可单独删除
- **统计**：消息数、API 调用/成功率/耗时等
- **快捷**：常用指令按钮
- **Astr配置**：拉取/编辑/保存 AstrBot 配置（需对应 scope），带 Diff 与历史回溯
- **命令**：命令帮助

## 控制台 API

在浏览器控制台可用 `MotBotAstr` 对象调试，例如：

```js
MotBotAstr.test('你好')            // 单测 API 通路
MotBotAstr.getConfig()             // 查看当前配置
MotBotAstr.setConfig('CHUNK_SIZE', 120)  // 改配置并持久化
MotBotAstr.resetConfig()           // 恢复默认
MotBotAstr.reloadSelectors()       // 重新加载页面选择器
MotBotAstr.stats()                 // 查看统计
```

## 安全提示

- 两个脚本均**不含**任何真实 API Key，Key 需自行填写。
- Key 会保存在浏览器 localStorage（明文），仅在本地使用，请勿在公共设备上填写。
- 脚本注入任意网页时请遵守目标网站的服务条款。

## 相关链接

- AstrBot 官网：https://astrbot.app/
- AstrBot HTTP API 文档：https://docs.astrbot.app/dev/openapi.html
- AstrBot 插件市场：https://plugins.astrbot.app/
