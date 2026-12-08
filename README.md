# agy-gemini MCP

花钱开了网页版 Gemini 会员，每月额度经常用不完；另一边 Antigravity / API 额度又很精贵、动不动就见底？

装上 **agy-gemini MCP**，在 **Antigravity App** 或兼容的 **Antigravity Prism** 对话框里输入 **`/gemini 你的问题`**，就能直接把需要深度思考、方案评审、长文分析、代码挑错的任务交给 Chrome 里已登录的网页版 Gemini 完成，再自动把结果带回 Antigravity 继续干活。

* **省 Antigravity / API 额度，不浪费网页版会员**：不用额外买 API Key，把本来就在付费的网页版 Gemini 额度用足不吃灰。
* **只有输入 `/gemini` 才触发**：平时正常对话完全不打扰，也不会偷偷把上下文往外发，想借网页版额度时再点名调用。
* **默认开最强档，也能随时切**：出厂默认自动切换到 **Gemini 4 Neon + 最高思考深度（xHigh）**；简单问题一句话就能临时切轻量模型几秒秒回，也可点击 Chrome 工具栏扩展图标随时改默认配置。
* **独立窗口、安全隔离、不扫本地文件**：用单独的专用 Chrome 窗口运行，不影响你日常用的浏览器，也不扫描你电脑里的本地代码和历史记录。

## 平时怎么用（`/gemini`）

在 Antigravity 任意会话里输入 **`/gemini <你的任务>`**（也支持完整插件命令 **`/gemini-web-bridge:gemini <你的任务>`**）。技能默认关闭自动唤醒（`disable-model-invocation: true`），只要你不敲 `/gemini`，模型绝对不会私下调用它。

### 3 个最常用场景

```text
# 1. 复杂难题 / 深度方案评审 → 不指定模型时走扩展设置（出厂默认 Gemini 4 Neon · xHigh）
/gemini 帮我审查这段状态机设计有没有并发竞态风险，顺便给个更简单的改法

# 2. 简单问题想几秒出结果 → 临时指定轻量模型与低思考档位
/gemini 用 4 Hydrogen 低推理强度快速对比一下 HTTP/2 和 HTTP/3 的区别

# 3. 账号没有 4 Neon 权限，或想沿用网页当前选好的模型
/gemini 保持当前网页模型（current），帮我把这段英文摘要改地道一点
```

### 模型与思考深度按这 3 级生效

1. **本次 `/gemini` 临时指定（最高优先）**：你在指令里点了哪款模型或档位，就仅这次按你的要求来。
2. **Chrome 工具栏扩展弹窗设置**：点击浏览器右上角的扩展图标，随时选默认模型（`Gemini 4 Neon` / `4 Hydrogen` / `Auto` / `4 Carbon` / `current`）、思考深度（`Low` / `Medium` / `High` / `xHigh`），还能直接点开内置的离线 **「快速上手教程」**。
3. **出厂默认**：啥都不改时，自动切换网页版到 **Gemini 4 Neon**，并选用账号可用的最高 Thinking level（**`xHigh`**，当前对应 `High · Extra thorough`）。

### 审阅模式 vs 自动发送

* **默认「审阅模式」（更稳妥）**：每次发给 Gemini 前，网页顶部会弹出琥珀色的 **「审阅待发送内容 · Antigravity」** 卡片，让你看一眼要发出去的内容，点确认才会真正发送。
* **「自动发送：开」（更省事）**：用熟之后，点击 Gemini 网页顶部开关（变成 **「自动发送：开」**）或在 Chrome 扩展弹窗里打开它，以后输入 `/gemini` 就会自动切模型、提交并把答案带回 Antigravity。遇到敏感或跨项目内容时建议保留审阅或先在 Gemini 新建一个对话；扩展也会自动检查当前是否有未发草稿、附件、正在回复或连接断开等情况，防止误发。

## 保姆级配置教程（macOS，约 3 分钟）

### 开始前准备（4 项检查）

1. **macOS 电脑**（当前一键脚本面向 macOS）。
2. **Docker Desktop**：提前安装并打开，等屏幕顶部菜单栏里的小鲸鱼图标不再转圈（表示本地引擎已就绪）。
3. **Node.js 22 或更新版本**：打开 macOS「终端」运行 `node -v`，看到 `v22.x.x` 或更高版本即可。
4. **Google Chrome**，以及 **Antigravity App**（或支持同一插件发现机制的 **Antigravity Prism**）。

### 第 1 步：下载仓库并一键安装（1–2 分钟）

打开「终端」，依次执行下面 4 行命令（安装器只会写入本项目的专用目录与插件目录，不会修改你平时的 Chrome 和主配置文件）：

```bash
git clone https://github.com/MarkDonish/agy-gemini-mcp.git
cd agy-gemini-mcp
./scripts/install.sh --dry-run
./scripts/install.sh
```

看到 `Installed Gemini Web Bridge. Open the launcher and load the installed extension in Chrome.` 就说明安装完成了。若你的 Docker CLI 安装在自定义路径，可在执行前通过 `DOCKER_BIN` 环境变量指定。

### 第 2 步：启动专用 Gemini 窗口并登录账号

运行安装好的启动器（任选一种方式即可）：

* **方式一（终端一行启动）**：

  ```bash
  open "$HOME/Library/Application Support/AntigravityGeminiBridge/Open Gemini Web Bridge.command"
  ```

* **方式二（Finder 双击）**：打开访达（Finder），按 `Command + Shift + G`，粘贴 `~/Library/Application Support/AntigravityGeminiBridge` 后回车，双击里面的 **`Open Gemini Web Bridge.command`**。

它会自动拉起 Antigravity（如果电脑同时装了 Prism 会优先打开 Prism；想强制指定可在终端命令后加 `--app` 或 `--prism`），并单独打开一个**全新的专用 Chrome 窗口**访问 `https://gemini.google.com/app`（完全隔离，不动你平时刷网页的 Chrome）。在这个专用窗口里登录你有会员额度的 Google 账号。

### 第 3 步：在专用 Chrome 加载桥接扩展（只需装一次）

1. 在刚才弹出的**专用 Chrome 窗口**地址栏输入 `chrome://extensions` 并回车。
2. 打开页面右上角的 **「开发者模式」** 开关。
3. 点击左上角的 **「加载已解压的扩展程序」**。
4. 在文件选择弹窗里按 `Command + Shift + G`，粘贴下面路径后回车并点击 **「选择」**：

   ```text
   ~/Library/Application Support/AntigravityGeminiBridge/extension
   ```

5. 看到 **Antigravity · Gemini Web Bridge** 卡片出现后，建议顺手点击浏览器地址栏右边的拼图图标，把它 **固定（Pin）到工具栏**，方便以后随时切换默认模型或查看内置教程。
6. 切回 Gemini 标签页按 `Command + R` 刷新一下，页面顶部就会多出 **「连接到 Antigravity」** 按钮。

### 第 4 步：在 Antigravity 启用插件并点击连接

1. 在 Antigravity 打开 **Customizations → Plugins**，找到并启用 **Web Gemini Bridge**（可在 MCP 面板确认出现 `gemini-web-bridge_bridge`）。
2. 回到专用 Chrome 的 Gemini 页面，点击顶部 **「连接到 Antigravity」**。
3. 如果 Chrome 弹窗询问本地网络 / 回环访问权限，点击 **「允许」**。
4. 按钮变成绿色的 **「已连接 Antigravity · 点击断开」**，说明已经彻底接通。

### 第 5 步：发第一条 `/gemini` 测试验收

1. 在 Antigravity 新开一个对话，输入并发送：

   ```text
   /gemini 用一句话解释什么是二分查找
   ```

2. 切回专用 Chrome，点击顶部琥珀色的 **「审阅待发送内容 · Antigravity」**，确认问题内容无误后点发送。
3. 等网页版 Gemini 答完，回答会自动回传到 Antigravity 对话里！试跑顺手之后，你可以按习惯打开 **「自动发送」**，后面连审阅确认这一步也能省掉。

## 常见问题排查

| 遇到的问题 | 怎么解决 |
| --- | --- |
| Docker 不可用或找不到 `desktop-linux` | 先启动 Docker Desktop，等状态栏小鲸鱼不再转圈后重试；若为自定义 Docker 路径，先设置 `DOCKER_BIN` |
| Gemini 页面顶部看不到连接按钮 | 确认扩展是装在**专用 Chrome 窗口**里（不是你日常 Chrome），装好后回 Gemini 页按 `Command + R` 刷新 |
| 点「连接到 Antigravity」一直不变绿 | 确认 Antigravity 的 **Web Gemini Bridge** 插件已打开、Docker 正在运行，并允许 Chrome 访问本地回环网络。如果是多开了 Antigravity App / Prism / CLI 导致旧残留进程占用了 `127.0.0.1:24651`，关掉旧版本残留进程后刷新 MCP 即可（新版会自动共享同一容器）。若重新运行过安装脚本，去扩展页点一次「重新加载」再刷新 Gemini |
| Antigravity 里找不到 `/gemini` 或 MCP | 检查插件是否已启用，然后**新开一个会话**试试；若之前升级过 Node.js 或清理过 Docker 镜像，重新跑一遍 `./scripts/install.sh`。也可尝试完整命令 `/gemini-web-bridge:gemini` |
| 账号没有 `4 Neon` 权限怎么办 | 点 Chrome 工具栏扩展图标，把默认模型改成 `4 Hydrogen`、`Auto` 或 `保持网页当前模型（current）` 即可 |
| 审阅或等回复超时了 | 去专用 Chrome 看看 Gemini 页是不是卡住或还没点发送；建议新建一个干净的 Gemini 对话后再发起 `/gemini` |
| 安装器提示目标目录已有未受管理的内容 | 按终端提示的名称，先把旧版残留目录或旧插件备份移走，再重新运行 `./scripts/install.sh` |
| Prism 没加载插件或打不开 | 确认使用的 Prism 版本支持 Antigravity 个人插件目录；可用启动器参数 `--app` 先在原版 Antigravity App 上验证 |

## 不想用了怎么彻底卸载

先在专用 Chrome 的 `chrome://extensions` 里移除扩展，然后回到仓库目录运行：

```bash
./scripts/uninstall.sh --dry-run
./scripts/uninstall.sh
```

脚本会清理本项目管理的插件、`/gemini` 技能、扩展文件、启动器与配对密钥。如果你想连专用 Chrome 浏览器缓存和 Docker 镜像也一并删掉，关闭专用窗口后删除 `~/Library/Application Support/AntigravityGeminiBridgeBrowser`，再在 Docker Desktop 的 **Images** 里删除对应镜像即可。

<details>
<summary>技术与安全实现细节（开发者可展开查看）</summary>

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

* 安装时会生成权限为 `600` 的本机配对密钥，并将本地构建镜像的 SHA-256 镜像 ID 写入插件 MCP 配置；重复安装保留同一套配对密钥。
* 官方参考：[Antigravity 自定义发现](https://antigravity.google/docs/customization-discovery/) · [Chrome 本地网络权限](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

### 自测验证

本机测试用 `ws` 模拟 Gemini 标签页，在 `24652` 使用一次性配对密钥，覆盖 MCP 发现、Origin 校验、HMAC 配对、样例白名单与请求对应关系：

```bash
npm --prefix container ci --ignore-scripts
node tests/smoke.cjs
```

也可以验证真实 Docker 转发和容器隔离设置（将 `sha256:…` 替换为本机通过 `container/Dockerfile` 构建并加载的完整镜像 ID）：

```bash
node tests/smoke.cjs --docker-image sha256:…
```

</details>

## 许可与致谢

本项目基于 Eyad / Trignod.ai 的 **Antigravity Universal AI Bridge v2.2.1**（上游提交：`eba2721c34a41791d12a1d087b103c250e74143b`），采用 **GPL-3.0-or-later** 开源。随附许可全文及修改说明：[上游源码](https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge/tree/eba2721c34a41791d12a1d087b103c250e74143b) · [LICENSE](LICENSE) · [NOTICE](NOTICE)。

## English summary

**agy-gemini MCP** helps you **save Antigravity and API quota** without letting your paid web Gemini subscription sit idle. Type **`/gemini <task>`** (or **`/gemini-web-bridge:gemini <task>`**) inside Antigravity App or compatible Prism builds to send deep thinking, code reviews, or long-form analysis to your already-signed-in web Gemini tab and bring the answer right back into your workflow.

* **Save quota & zero extra API fees:** Reuse your web Gemini subscription quota directly instead of burning precious Antigravity or paid API quota.
* **Explicit `/gemini` trigger only:** Built with `disable-model-invocation: true`, so normal chats are never redirected or leaked automatically.
* **Best model by default, easy to override:** Automatically selects **Gemini 4 Neon · xHigh** (the highest available Thinking level) out of the box, or click the Chrome toolbar extension icon to change defaults, toggle **Review / Auto-send**, or read the built-in offline Quick Start guide.
* **Quick macOS setup:** Start Docker Desktop (with Node.js 22+ ready), run `./scripts/install.sh --dry-run` and `./scripts/install.sh`, open **Open Gemini Web Bridge.command**, load its `extension` folder in the dedicated Chrome window, enable **Web Gemini Bridge** in Antigravity Plugins, click **连接到 Antigravity** on Gemini, and run `/gemini <task>`. Use `./scripts/uninstall.sh` to remove the managed installation.

Runs inside an isolated, read-only, `--network none` Docker container with mutual-HMAC pairing and per-frame signatures. Licensed under GPL-3.0-or-later, derived from Eyad-Eladawy/antigravity-universal-ai-bridge v2.2.1 ([LICENSE](LICENSE) · [Attribution](NOTICE)).
