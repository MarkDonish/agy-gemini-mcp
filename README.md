# agy-gemini MCP

在 **Antigravity App** 或支持同一插件发现机制的 **Antigravity Prism** 中，只需输入 **`/gemini <你的任务>`**，即可通过隔离 MCP 自动整理去敏上下文、调度 Chrome 中已登录的网页版 Gemini 完成思考并将结果带回 Antigravity。默认使用 **Gemini 4 Neon · xHigh**，并支持逐次审阅或一键切换自动发送。

## 触发方式与用法（`/gemini`）

1. **显式触发命令**：在任意会话中输入 **`/gemini <任务>`**（也支持插件完整命名空间 **`/gemini-web-bridge:gemini <任务>`**）。技能默认启用 `disable-model-invocation: true`，**不会**在未输入 `/gemini` 时由模型自行调用或静默外发对话上下文。
2. **模型与推理强度调度（3 级优先级）**：
   1. **单次指令显式指定**（最高优先）：在 `/gemini` 中指定模型或推理强度时，仅对本次任务生效。
   2. **Chrome 扩展展开页偏好**：点击浏览器工具栏扩展图标即可随时修改默认模型、Thinking level 与审阅/自动发送模式，弹窗内附有离线 **「快速上手教程」** 入口。
   3. **出厂默认设置**：未修改时自动切换网页版到 **Gemini 4 Neon**，并将 Thinking level 选到账号可用的**最高档**（**xHigh**，当前对应 `High · Extra thorough`）。
3. **常用触发示例**：

   ```text
   # 1. 不指定模型和推理强度 → 走扩展弹窗配置（出厂默认 Neon · xHigh 深度分析）
   /gemini 帮我审查这段状态机设计有没有并发竞态风险

   # 2. 单次指定轻量化模型与低推理档位 → 几秒内快速返回
   /gemini 用 4 Hydrogen 低推理强度快速对比 HTTP/2 和 HTTP/3 的多路复用

   # 3. 保持网页当前已手动选择的模型与档位（适合不含 4 Neon 的账号）
   /gemini 保持当前网页模型（current），帮我润色这段英文摘要
   ```

4. **审阅模式 vs 自动发送**：默认每次发送前在 Gemini 页弹出琥珀色 **「审阅待发送内容 · Antigravity」** 供人工确认；在扩展弹窗或 Gemini 页顶部切换到 **「自动发送：开」** 后，`/gemini` 任务会直接自动切模型、提交并回传结果。

## 安全架构

```text
Antigravity App / Prism ── MCP stdio ── 本机代理 ── 隔离容器
  (并发会话经 0600 IPC 复用同一容器)         ↕
                                    127.0.0.1:24651
                                           ↕
                                    Chrome 扩展 → Gemini
```

| 项目 | 上游 v2.2.1 | agy-gemini MCP（本仓库） |
| --- | --- | --- |
| MCP 执行 | 在宿主 Node.js 进程中运行 | Docker `--network none`、`--read-only`、非 root、移除 Linux capabilities。多会话通过 `gwb-ipc-v1` HMAC 认证的 `0600` 本地 Unix IPC 共享同一隔离容器，容器无端口发布 |
| 网页配对 | 本机 WebSocket 和多站点 Origin 白名单 | 仅 Gemini Origin，固定路径与子协议。双向随机数 HMAC-SHA-256 握手后，所有帧均使用会话派生双向密钥与 `seq` 逐帧签名防篡改，单次只连一个标签页 |
| Agent 规则 | 启动时写入 `~/.gemini/GEMINI.md` | 通过插件与显式调用的 `/gemini`（`disable-model-invocation: true`）接入，不修改 `~/.gemini/GEMINI.md` |
| 主机文件 | 扫描工作区上下文和记忆，并接受文件路径 | 主机文件扫描为零。容器仅只读挂载配对文件与公开样例 `hello.txt`，工具严格校验任务文本、白名单模型/档位参数 |
| 发送方式 | 网页扩展自动提交任务 | 默认逐次审阅，扩展弹窗支持自选模型（默认 `Neon`）、推理强度（默认 `xHigh`）、内置教程及审阅/自动发送实时切换 |

HMAC 配对用于验证本机连接双方的身份。网页版 Gemini 接收已发送的任务文本，按当前登录账号处理。浏览器扩展只在 `gemini.google.com` 生效。安装时 Docker 会取得构建依赖，运行时容器只保有自身回环网络。

## 快速开始

需要 macOS、已启动的 Docker Desktop、Node.js 22 或更新版、Google Chrome，以及 Antigravity App 或兼容的 Prism。

1. 在仓库根目录预检并安装。

   ```bash
   ./scripts/install.sh --dry-run
   ./scripts/install.sh
   ```

   安装器生成两份仅当前用户可读的配对文件，权限均为 `600`。它把本地构建的 SHA-256 镜像 ID 写入插件自己的 MCP 配置，运行时按此 ID 使用本地镜像。重复安装保留这套安装管理的配对密钥。Docker CLI 默认从标准路径发现，也可通过 `DOCKER_BIN` 指定绝对路径。

2. 从 Finder 打开 `~/Library/Application Support/AntigravityGeminiBridge/Open Gemini Web Bridge.command`。启动器优先打开已安装的 Prism，其次打开 Antigravity App，并启动专用 Chrome 窗口。要指定应用，可从终端在启动器路径后加 `--app` 或 `--prism`。在专用窗口中登录你要使用的 Gemini 账号。

3. 在同一个 Chrome 窗口打开 `chrome://extensions`，启用 **开发者模式**，选择 **加载已解压的扩展程序**。目录选 `~/Library/Application Support/AntigravityGeminiBridge/extension`。这个目录包含本机生成的 `pairing.js`。加载完成后刷新 Gemini 标签页。

4. 在 Antigravity 的 **Customizations → Plugins** 启用 **Web Gemini Bridge**。在 MCP 面板确认出现 `gemini-web-bridge_bridge`。回到 Gemini，点击 **连接到 Antigravity**，等待按钮变绿。如果 Chrome 询问，可为 Gemini 网站授予回环访问权限。 [Antigravity 自定义发现](https://antigravity.google/docs/customization-discovery/) · [Chrome 本地网络权限](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

5. 在 Antigravity 中输入 `/gemini 用一句话解释二分查找`。看到 Chrome 上的 **审阅待发送内容 · Antigravity** 后，点击它，查看完整任务文本并确认发送。插件同时提供 `/gemini-web-bridge:gemini`。

> **扩展展开页与默认模型提醒**：点击 Chrome 工具栏上的扩展图标即可打开设置面板与内置「快速上手教程」入口。你可以在面板里随时自选默认任务模型与推理强度（出厂默认 **Gemini 4 Neon · xHigh**，自动选用账号 Thinking level 的最高可用档如 `High`），也可一键切换审阅/自动发送模式。若在 `/gemini` 指令中显式指定模型或推理档位（例如 `/gemini 用 4 Hydrogen 低推理强度快速回答…` 或 `Auto`），该次调用优先按指定配置执行；如账号无 `4 Neon` 权限，可在弹窗或指令中选择「保持网页当前模型（`current`）」。

点击 Gemini 页顶部的 **审阅模式** 可切换到 **自动发送：开**。开启后，任务直接发往已配对标签页当前打开的对话。再次点击即可回到逐次审阅。扩展会检查当前对话、账号信息和输入框状态，遇到已有草稿、附件、正在生成或配对中断时会中止对应操作。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| Docker 不可用或找不到 `desktop-linux` | 启动 Docker Desktop，等本机引擎就绪后重试。自定义安装可设置 `DOCKER_BIN` |
| 安装器提示目标目录已有未受管理的内容 | 备份并移走提示的旧插件、旧技能或旧安装目录，再重新安装 |
| 找不到 `/gemini` 或 MCP | 检查插件是否启用，打开新会话。若之前升级过 Node.js 或清理过 Docker 镜像，重新运行安装器。插件命令为 `/gemini-web-bridge:gemini` |
| Gemini 页没有连接按钮 | 确认已在当前专用 Chrome 窗口加载安装后的扩展，再刷新 Gemini 对话页 |
| 连接不上或端口占用 | 检查插件 MCP 和 Docker 是否已启动，查看 Chrome 对 Gemini 的回环权限。如果同时运行 Antigravity App、Prism 与 `agy acp` / CLI，本机代理会通过当前用户私有的 `0600` Unix 域套接字自动共享同一个隔离容器与 `127.0.0.1:24651` 端口；若仍有旧版本残留进程占着端口，停掉旧进程后再刷新 MCP 即可。若重建了配对文件，在扩展页点重新加载，再刷新 Gemini |
| 审阅或回复超时 | 检查当前 Gemini 对话里是否已经提交任务。回到空闲的 Gemini 会话再发起请求。网页界面变动也可能影响编辑器和回复识别 |
| Prism 打不开或插件未加载 | 检查所用 Prism 是否支持 Antigravity 的个人插件目录。可用启动器的 `--app` 参数检查原版 Antigravity App |

## 自测

本机测试用 `ws` 模拟 Gemini 标签页，在 `24652` 使用一次性配对密钥，覆盖 MCP 发现、Origin 校验、HMAC 配对、样例白名单和请求对应关系。

```bash
npm --prefix container ci --ignore-scripts
node tests/smoke.cjs
```

也可以验证真实 Docker 转发和容器隔离设置。将 `sha256:…` 替换为本机通过 `container/Dockerfile` 构建并加载的完整镜像 ID。

```bash
node tests/smoke.cjs --docker-image sha256:…
```

## 卸载

结束桥接会话，在 `chrome://extensions` 移除扩展，再从仓库运行以下命令。

```bash
./scripts/uninstall.sh --dry-run
./scripts/uninstall.sh
```

脚本清除本项目管理的插件、`/gemini` 技能、扩展、启动器及配对文件。若要清理专用 Chrome 数据或 Docker 镜像，可在关闭专用窗口后删除 `~/Library/Application Support/AntigravityGeminiBridgeBrowser`，并在 Docker Desktop 的 Images 界面删除对应镜像。

## 许可与致谢

本项目基于 Eyad / Trignod.ai 的 **Antigravity Universal AI Bridge v2.2.1**，上游提交为 `eba2721c34a41791d12a1d087b103c250e74143b`。本项目采用 **GPL-3.0-or-later**。随附许可全文及修改说明。 [上游源码](https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge/tree/eba2721c34a41791d12a1d087b103c250e74143b) · [LICENSE](LICENSE) · [NOTICE](NOTICE)

## English summary

**agy-gemini MCP (Gemini Web Bridge)** lets you explicitly dispatch tasks to web Gemini in a dedicated Chrome window via **`/gemini <task>`** (or **`/gemini-web-bridge:gemini <task>`**) inside Antigravity App or compatible Prism builds. With `disable-model-invocation: true`, prompts are only sent when you explicitly trigger `/gemini`. It runs the MCP server in a read-only, network-isolated Docker container (`--network none`), relays traffic over mutual-HMAC WebSocket framing with per-frame `seq` signatures, and shares the container cleanly across concurrent Antigravity/`agy` sessions via `0600` HMAC-authenticated local IPC.

**How `/gemini` triggering & model defaults work:** Click the Chrome toolbar extension icon to open the settings popup and built-in **Quick Start** guide. Priority order: (1) any per-task model/reasoning explicitly mentioned in `/gemini <task>` (e.g., `/gemini using 4 Hydrogen with low reasoning...` or `model="current"` to keep the active tab model), (2) the popup preference saved in `chrome.storage.local`, and (3) factory default **Gemini 4 Neon · xHigh** (selecting the highest available Thinking level such as `High`). Review-before-send is the default; auto-send can be toggled in the popup or on the Gemini page bar.

On macOS, start Docker Desktop and run `./scripts/install.sh --dry-run` followed by `./scripts/install.sh`. Open **Open Gemini Web Bridge.command** from the installed folder above, load its `extension` folder as an unpacked Chrome extension, enable the Antigravity plugin, and click **连接到 Antigravity** in the Gemini tab. Invoke `/gemini <task>` in Antigravity. Use `./scripts/uninstall.sh` to remove the managed installation.

GPL-3.0-or-later, derived from Eyad-Eladawy/antigravity-universal-ai-bridge v2.2.1. [License](LICENSE) · [Attribution](NOTICE)
