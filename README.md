# Gemini Web Bridge

在 **Antigravity App** 或支持同一插件发现机制的 **Antigravity Prism** 中输入 `/gemini <任务>`，通过隔离的 MCP 把指定任务交给 Chrome 中已登录的网页版 Gemini，再把本轮回复带回 Antigravity。适合咨询、方案复核和第二意见，默认每条发送前都由你审阅。

## 安全架构

```text
Antigravity App / Prism ── MCP stdio ── 本机代理 ── 隔离容器
                                         ↕
                                  127.0.0.1:24651
                                         ↕
                                  Chrome 扩展 → Gemini
```

| 项目 | 上游 v2.2.1 | Gemini Web Bridge |
| --- | --- | --- |
| MCP 执行 | 在宿主 Node.js 进程中运行 | Docker `--network none`、`--read-only`、非 root、移除 Linux capabilities。宿主代理经 Docker stdio 转发，容器无端口发布 |
| 网页配对 | 本机 WebSocket 和多站点 Origin 白名单 | 仅 Gemini Origin，固定路径和子协议。双方使用独立随机数和 HMAC-SHA-256 验证配对，同一时刻只连接一个标签页 |
| Agent 规则 | 启动时写入 `~/.gemini/GEMINI.md` | 通过插件和显式调用的 `/gemini` 技能接入。`~/.gemini/GEMINI.md` 保持原状 |
| 主机文件 | 扫描工作区上下文和记忆，并接受文件路径 | 主机文件扫描为零。容器仅挂载配对文件和公开样例 `hello.txt`，均为只读。工具只接受任务文本和可选的样例名 |
| 发送方式 | 网页扩展自动提交任务 | 默认逐次审阅，允许在 Gemini 页切换自动发送。偏好保存于扩展独立的 `chrome.storage.local` |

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

Gemini Web Bridge sends explicit `/gemini` requests from Antigravity App or compatible Prism builds to web Gemini in a dedicated Chrome window. It uses a read-only, network-isolated MCP container, a loopback relay, and mutual HMAC pairing. Review is the default. Auto-send is an opt-in preference saved in the extension.

**Extension popup, Quick Start & model defaults:** Click the Chrome toolbar extension icon to open the settings popup and built-in **Quick Start** guide. Users can customize their default model, Thinking level, and review/auto-send toggle directly in the popup (factory default: **Gemini 4 Neon · xHigh**, which picks the highest available Thinking level such as `High`). Any model or reasoning intensity explicitly specified in `/gemini` (e.g. `4 Hydrogen`, `Auto`, `low`/`medium`/`high`/`xhigh`, or `current`) overrides the popup default for that request.

On macOS, start Docker Desktop and run `./scripts/install.sh --dry-run` followed by `./scripts/install.sh`. Open **Open Gemini Web Bridge.command** from the installed folder above, load its `extension` folder as an unpacked Chrome extension, enable the Antigravity plugin, and click **连接到 Antigravity** in the Gemini tab. Invoke `/gemini <task>` in Antigravity. Use `./scripts/uninstall.sh` to remove the managed installation.

GPL-3.0-or-later, derived from Eyad-Eladawy/antigravity-universal-ai-bridge v2.2.1. [License](LICENSE) · [Attribution](NOTICE)
