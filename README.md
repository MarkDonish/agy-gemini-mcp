# agy-gemini MCP

花钱开了网页版 Gemini 会员，每月额度经常用不完；另一边 Antigravity / API 额度又很精贵、动不动就见底？

装上 **agy-gemini MCP**，在 **Antigravity App** 或兼容的 **Antigravity Prism** 对话框里输入 **`/gemini 你的问题`**，就能直接把需要深度思考、方案评审、长文分析、代码挑错的任务交给 Chrome 里已登录的网页版 Gemini 完成，再自动把结果带回 Antigravity 继续干活。

* **省 Antigravity / API 额度，不浪费网页版会员**：不用额外买 API Key，把本来就在付费的网页版 Gemini 额度用足不吃灰。
* **支持单账号防风控限流 + 多账号扩容至 5 路并发 + 自动连接**：打开专用 Chrome 的 Gemini 对话页后扩展会自动连接变绿；单 Google 账号默认锁定最多 **3 路**并发降低风控压力，在浏览器添加其他 Google 账号即可自动扩充至最多 **5 路**并跨账号交替分摊（带 `1.5–2.1s` 随机错峰、20 槽 FIFO 队列、15 秒冷启动等待窗与人机验证秒检熔断）。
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

### 多个任务同时跑、单账号并发上限与多账号扩容

为降低触发 Google 网页版频控与人机验证的概率，桥接器采用 **「单账号限流锁死 + 同浏览器多账号扩容」** 机制：

| 维度 | 上限与规则 | 说明 |
| --- | --- | --- |
| **单个 Google 账号并发上限** | **最多 3 路并行（硬上限）** | 容器通过本地单向匿名哈希区分账号（不上传邮箱）。同一账号开第 4 页会被自动拦截并提示「`单账号已满 3 路防风控上限 · 添加账号可扩容`」，防止单账号并发过高触发风控 |
| **多账号总并发上限** | **最多 5 路并行** | 添加第二个（或更多）Google 账号后自动解锁至 5 路并行，容器按**跨账号交替轮询**分派任务，既扩充并发又分摊单账号风控压力 |
| **超出并发自动排队** | **最多 20 槽 FIFO 队列** | 当前已连窗口全忙时自动排队，并发派发带 `1.5–2.1s` 随机错峰，不再直接报错中断 |

#### 如何在同一个专用 Chrome 里登录多个账号扩容（免装多浏览器、免重装扩展）

**同一个专用 Chrome 的不同标签页 / 窗口可以直接登录不同的 Google 账号**，无需再装第二个浏览器或重复加载扩展：

1. 在专用 Chrome 右上角点击 Google 头像 → **「添加其他账号」**，登录第二个 Google 账号（只需登录一次，后续重启会自动记住登录态）。
2. 在不同的标签页或独立窗口中分别打开不同账号的 Gemini 对话页（Google 多账号 URL 形如 `https://gemini.google.com/u/0/app`、`https://gemini.google.com/u/1/app`）。
3. 扩展等各页面输入框与模型选择器就绪后会**自动识别所属账号并自动连接变绿**（无需逐页手点；可在扩展弹窗关闭「打开页面自动连接」改回手动点击，单页点「点击断开」仅断开当前页）。

> **多账号混跑提示**：如果两个账号的会员档位不同（例如一个解锁了 `Gemini 4 Neon`，另一个是基础档位），建议点击 Chrome 扩展图标把默认模型设为 **「保持网页当前模型（`current`）」**，或在 `/gemini` 指令中指定双方都可用的模型，避免被分配到未解锁该模型的账号而报错。

#### 并发稳定性与风控保护

* **多页并发建议 & 防后台节流**：启动器已默认注入 Chromium 防后台节流参数（`--disable-background-timer-throttling` 等）；重度并行时建议为每个并发页打开**独立窗口**（可同位叠放，重复打开启动器即可），避免同一窗口内后台标签页暂停 `requestAnimationFrame`；扩展同时内置后台完成态兜底检测与重载扩展后旧页自动退槽保护。
* **人机验证秒检 & 全池熔断**：若高频调用触发 Google 网页版人机验证（reCAPTCHA / 异常流量校验），扩展会立即中止当前任务并提示你手动通过，容器同步熔断清空剩余排队请求，防止继续派发加重风控（绝不自动绕过验证码）。
* **冷启动等待 & 断线自动重连**：发起 `/gemini` 时若暂时没有已连页面，容器会等待最多 **15 秒**接住刚打开或正在重连的页面；遇到休眠、闪断或 MCP 刷新，扩展会以 1–5 秒退避自动重连回绿灯。

## 保姆级配置教程（macOS / Windows 10/11，约 3 分钟）

### 开始前准备（4 项检查）

1. **系统支持**：macOS，或 Windows 10 / 11（支持 WSL2 Linux 容器）。
2. **Docker Desktop**：提前安装并打开，等引擎启动就绪（macOS 等顶部小鲸鱼不再转圈；Windows 请确认启用默认的 **WSL2 / Linux containers** 模式）。
3. **Node.js 22 或更新版本**：打开终端（Windows 打开 PowerShell）运行 `node -v`，看到 `v22.x.x` 或更高版本即可。
4. **Google Chrome**，以及 **Antigravity App**（或支持同一插件发现机制的 **Antigravity Prism**）。

> **说明**：全流程已在 macOS 实机完成端到端闭环验证；Windows 10 / 11 已按同等安全隔离标准补齐脚本、命名管道多开复用与 ACL 权限锁并通过跨平台单元测试，欢迎 Windows 用户实机验证反馈。

---

### macOS 5 步教程

1. **第 1 步：下载仓库并一键安装（1–2 分钟）**

   打开「终端」，依次执行（不会改动你日常使用的 Chrome 和主配置文件；自定义 Docker 路径可通过 `DOCKER_BIN` 指定）：

   ```bash
   git clone https://github.com/MarkDonish/agy-gemini-mcp.git
   cd agy-gemini-mcp
   ./scripts/install.sh --dry-run
   ./scripts/install.sh
   ```

   看到 `Installed Gemini Web Bridge. Open the launcher and load the installed extension in Chrome.` 即安装成功。

2. **第 2 步：启动专用 Gemini 窗口并登录账号**

   任选一种方式启动（会自动打开 Antigravity/Prism 与独立专用 Chrome，想指定应用可加 `--app` 或 `--prism`）：

   * **终端一行启动**：
     ```bash
     open "$HOME/Library/Application Support/AntigravityGeminiBridge/Open Gemini Web Bridge.command"
     ```
   * **Finder 双击**：打开访达，按 `Command + Shift + G`，粘贴 `~/Library/Application Support/AntigravityGeminiBridge` 后回车，双击 **`Open Gemini Web Bridge.command`**。

   在弹出的**专用 Chrome 窗口**里登录你有会员额度的 Google 账号。

3. **第 3 步：在专用 Chrome 加载扩展（只需装一次）**
   1. 在**专用 Chrome 窗口**地址栏输入 `chrome://extensions` 回车，打开右上角 **「开发者模式」**。
   2. 点击 **「加载已解压的扩展程序」**，按 `Command + Shift + G` 粘贴下面路径并点 **「选择」**：
      ```text
      ~/Library/Application Support/AntigravityGeminiBridge/extension
      ```
   3. 建议顺手点地址栏右上角拼图图标，把 **Antigravity · Gemini Web Bridge** 固定到工具栏。
   4. 切回 Gemini 标签页按 `Command + R` 刷新，确认顶部出现 **「连接到 Antigravity」** 按钮。

4. **第 4 步：启用插件并自动连接**
   1. 在 Antigravity 打开 **Customizations → Plugins**，启用 **Web Gemini Bridge**（MCP 面板出现 `gemini-web-bridge_bridge`）。
   2. 回到专用 Chrome 的 Gemini 页面（扩展默认会自动连接；如有本地网络/回环访问弹窗点 **「允许」**，若关闭了自动连接则手动点 **「连接到 Antigravity」**）。
   3. 按钮变成绿色 **「已连接 Antigravity · 点击断开」** 即打通。

5. **第 5 步：发第一条 `/gemini` 测试验收**

   在 Antigravity 新开对话发送 `/gemini 用一句话解释什么是二分查找`，去专用 Chrome 点击顶部琥珀色 **「审阅待发送内容 · Antigravity」** 确认发送，等网页版答完就会自动回到 Antigravity。

---

### Windows 10 / 11 5 步教程

1. **第 1 步：打开普通 PowerShell 下载并一键安装（1–2 分钟）**

   打开普通的 **PowerShell** 窗口（**不要使用“以管理员身份运行”**），依次执行：

   ```powershell
   git clone https://github.com/MarkDonish/agy-gemini-mcp.git
   cd agy-gemini-mcp
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -DryRun
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```

   看到 `Installed Gemini Web Bridge. Open Open Gemini Web Bridge.cmd and load the installed extension in Chrome.` 即安装成功。脚本会自动锁定配对密钥仅当前 Windows 账号和 SYSTEM 可读；如 Docker 装在自定义位置，可提前设置 `$env:DOCKER_BIN`。

2. **第 2 步：启动专用 Gemini 窗口并登录账号**

   按 `Win + R` 打开“运行”，输入下面路径回车，然后双击里面的 **`Open Gemini Web Bridge.cmd`**（也支持命令行加 `--app` 或 `--prism`）：

   ```text
   %LOCALAPPDATA%\AntigravityGeminiBridge
   ```

   它会自动检查并唤醒 Docker Desktop、打开 Antigravity / Prism，并弹出独立专用的 Chrome 窗口访问 `https://gemini.google.com/app`（不影响日常 Chrome）。在专用窗口登录你有会员额度的 Google 账号。

3. **第 3 步：在专用 Chrome 加载扩展（只需装一次）**
   1. 在**专用 Chrome 窗口**地址栏输入 `chrome://extensions` 回车，打开右上角 **「开发者模式」**。
   2. 点击 **「加载已解压的扩展程序」**，在文件夹选择框顶部路径栏粘贴下面地址回车并选择文件夹：
      ```text
      %LOCALAPPDATA%\AntigravityGeminiBridge\extension
      ```
   3. 建议点地址栏右上角拼图图标，把 **Antigravity · Gemini Web Bridge** 固定到工具栏。
   4. 切回 Gemini 标签页按 `Ctrl + R` 刷新，确认顶部出现 **「连接到 Antigravity」** 按钮。

4. **第 4 步：启用插件并自动连接**
   1. 在 Antigravity 打开 **Customizations → Plugins**，启用 **Web Gemini Bridge**（MCP 面板出现 `gemini-web-bridge_bridge`）。
   2. 回到专用 Chrome 的 Gemini 页面（扩展默认会自动连接；如有本地网络访问询问点 **「允许」**，若关闭了自动连接则手动点 **「连接到 Antigravity」**）。
   3. 按钮变成绿色 **「已连接 Antigravity · 点击断开」** 即打通。

5. **第 5 步：发第一条 `/gemini` 测试验收**

   在 Antigravity 新开对话发送 `/gemini 用一句话解释什么是二分查找`，切到专用 Chrome 点击顶部琥珀色 **「审阅待发送内容 · Antigravity」** 确认发送，等网页版答完就会自动回到 Antigravity。之后可随时按习惯开启 **「自动发送」**。

## 常见问题排查

| 遇到的问题 | 怎么解决 |
| --- | --- |
| Docker 不可用或找不到 `desktop-linux` | 先启动 Docker Desktop 等引擎就绪后重试；Windows 需开启默认的 WSL2 Linux 容器模式（不要切到 Windows containers）。自定义路径可通过 `DOCKER_BIN` 指定 |
| Gemini 页面顶部看不到连接按钮 | 确认扩展是装在**专用 Chrome 窗口**里（不是你日常 Chrome），装好后回 Gemini 页刷新（macOS 按 `Command + R`，Windows 按 `Ctrl + R`） |
| 点「连接到 Antigravity」一直不变绿 | 确认 Antigravity 的 **Web Gemini Bridge** 插件已打开、Docker 正在运行，并允许 Chrome 访问本地回环网络。如果多开了 Antigravity App / Prism / CLI 且旧进程占着 `127.0.0.1:24651`，关掉旧版残留进程后刷新 MCP 即可（新版会自动通过本机认证通道共享同一容器）。若重新安装过，去扩展页点一次「重新加载」再刷新 Gemini |
| Antigravity 里找不到 `/gemini` 或 MCP | 检查插件是否已启用，然后**新开一个会话**试试；若升级过 Node.js 或清理过 Docker 镜像，重新跑一遍安装脚本（macOS `./scripts/install.sh` / Windows `install.ps1`）。也可尝试完整命令 `/gemini-web-bridge:gemini` |
| Windows 双击启动器提示找不到 Chrome / Antigravity | 安装器默认检查标准安装路径；如果软件装在自定义盘符，手动打开 Antigravity 后运行专用浏览器命令或确保 Chrome 位于标准目录即可 |
| 账号没有 `4 Neon` 权限怎么办 | 点 Chrome 工具栏扩展图标，把默认模型改成 `4 Hydrogen`、`Auto` 或 `保持网页当前模型（current）` 即可 |
| 审阅或等回复超时了 | 去专用 Chrome 看看 Gemini 页是不是卡住或还没点发送；建议新建一个干净的 Gemini 对话后再发起 `/gemini` |
| 同时给好几个任务发 `/gemini` 想一起跑 | 只连 1 页时会自动排队顺序执行（最多 20 排队）；单 Google 账号锁定最多 **3 页**并行防风控，在专用 Chrome 右上角添加其他 Google 账号并打开新窗口可自动扩充至最多 **5 页**（跨账号交替分派；推荐用独立叠放窗口避免后台 `rAF` 暂停） |
| 扩展显示「单账号已满 3 路防风控上限」或「已满 5 页总并发上限」 | 单账号已连满 3 页防风控上限时，新增同账号窗口会自动停止重试；如需更高并发或降低单账号风控压力，在专用 Chrome 右上角添加另一个 Google 账号打开新对话窗口即可扩容至 5 路；若重载过扩展，旧页会自动退槽并显示「扩展已更新 · 点击刷新此页」 |
| 安装器提示目标目录已有未受管理的内容 | 按终端提示的名称，先把旧版残留目录或旧插件备份移走，再重新运行安装脚本 |
| Prism 没加载插件或打不开 | 确认所用 Prism 版本支持 Antigravity 个人插件目录；可用启动器参数 `--app` 先在原版 Antigravity App 上验证 |

## 不想用了怎么彻底卸载

先在专用 Chrome 的 `chrome://extensions` 里移除扩展，然后按对应平台运行卸载命令：

* **macOS**：
  ```bash
  ./scripts/uninstall.sh --dry-run
  ./scripts/uninstall.sh
  ```
* **Windows 10 / 11（普通 PowerShell）**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -DryRun
  powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1
  ```

脚本会清理本项目管理的插件、`/gemini` 技能、扩展文件、启动器与配对密钥。如需连专用 Chrome 数据和 Docker 镜像也一并清理，关闭专用窗口后删除浏览器数据目录（macOS 为 `~/Library/Application Support/AntigravityGeminiBridgeBrowser`，Windows 为 `%LOCALAPPDATA%\AntigravityGeminiBridgeBrowser`），再在 Docker Desktop 的 **Images** 里删掉对应镜像即可。

<details>
<summary>技术与安全实现细节（开发者可展开查看）</summary>

```text
Antigravity App / Prism ── MCP stdio ── 本机代理 ── 隔离容器
  (并发会话经私有认证 IPC 复用同一容器)      ↕
                                    127.0.0.1:24651
                                           ↕
                                    Chrome 扩展 → Gemini
```

| 项目 | 上游 v2.2.1 | agy-gemini MCP（本仓库） |
| --- | --- | --- |
| MCP 执行 | 在宿主 Node.js 进程中运行 | Docker `--network none`、`--read-only`、非 root（macOS 绑定当前 UID/GID，Windows 使用容器非 root 用户 `1000:1000`）、移除 Linux capabilities。多会话通过 `gwb-ipc-v1` HMAC 认证的本机私有 IPC（macOS `0600` Unix Socket / Windows 不可预测命名管道）共享同一隔离容器，容器无端口发布 |
| 网页配对 | 本机 WebSocket 和多站点 Origin 白名单 | 仅 Gemini Origin，固定路径与子协议。双向随机数 HMAC-SHA-256 握手并绑定 16 位匿名 `accountKey`（不传邮箱），单账号锁定最多 3 页防风控、多账号可扩展至最多 5 页并跨账号交替调度（`1.5–2.1s` 随机错峰、20 槽 FIFO 队列、15 秒冷启动等待窗与人机验证全池熔断），扩展支持页面就绪自动连接、后台完成态兜底、重载失效自动退槽与断线自动重连 |
| Agent 规则 | 启动时写入 `~/.gemini/GEMINI.md` | 通过插件与显式调用的 `/gemini`（`disable-model-invocation: true`）接入，不修改 `~/.gemini/GEMINI.md` |
| 主机文件 | 扫描工作区上下文和记忆，并接受文件路径 | 主机文件扫描为零，并在宿主侧拦截 symlink / Windows NTFS Junction。容器仅只读挂载配对文件与公开样例 `hello.txt`，工具严格校验任务文本、白名单模型/档位参数 |
| 发送方式 | 网页扩展自动提交任务 | 默认逐次审阅，扩展弹窗支持自选模型（默认 `Neon`）、推理强度（默认 `xHigh`）、内置教程及审阅/自动发送实时切换 |

* 安装时会用平台最小权限机制锁定配对文件（macOS 为 `600`，Windows 通过语言无关 SID 的 `icacls` 仅授予当前用户与 `SYSTEM` 权限），并将本地构建镜像的 SHA-256 镜像 ID 写入插件 MCP 配置；重复安装保留同一套配对密钥。
* 官方参考：[Antigravity 自定义发现](https://antigravity.google/docs/customization-discovery/) · [Chrome 本地网络权限](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

### 自测验证

本机测试用 `ws` 模拟 Gemini 标签页，在 `24652` 使用一次性配对密钥，覆盖 MCP 发现、Origin 校验、HMAC 配对、样例白名单与请求对应关系，并包含 Windows 跨平台逻辑与 PowerShell 脚本静态校验：

```bash
npm --prefix container ci --ignore-scripts
node tests/win-compat.cjs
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
* **Per-account anti-risk cap (3/account) & same-browser multi-account scaling (up to 5 total):** Gemini tabs auto-connect once hydrated (toggleable in the popup) using an anonymous HMAC `accountKey` (no email leaves the browser). Each Google account is hard-capped at **3 concurrent tabs** to reduce rate-limit and CAPTCHA risk. Different tabs/windows in the **same dedicated Chrome** can sign into different Google accounts (via Chrome's Google account switcher, e.g. `/u/0/app` and `/u/1/app`) to automatically expand concurrency up to **5 parallel tabs** with cross-account alternation, **1.5–2.1s jittered monotonic stagger**, a **20-slot FIFO queue**, a **15-second cold-start pairing wait window**, Chromium anti-throttling launcher flags, background-tab completion fallbacks, stale-tab disconnect on extension reload, and immediate CAPTCHA detection that pauses queued dispatches for manual verification.
* **Explicit `/gemini` trigger only:** Built with `disable-model-invocation: true`, so normal chats are never redirected or leaked automatically.
* **Best model by default, easy to override:** Automatically selects **Gemini 4 Neon · xHigh** (the highest available Thinking level) out of the box, or click the Chrome toolbar extension icon to change defaults, toggle **Review / Auto-send**, or read the built-in offline Quick Start guide.
* **Quick setup (macOS & Windows 10/11):** Start Docker Desktop (with Node.js 22+ ready), run `./scripts/install.sh --dry-run` & `./scripts/install.sh` on macOS — or `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -DryRun` & `.\scripts\install.ps1` from a regular (non-admin) PowerShell window on Windows — open **Open Gemini Web Bridge.command** / **Open Gemini Web Bridge.cmd**, load its `extension` folder in the dedicated Chrome window, enable **Web Gemini Bridge** in Antigravity Plugins (tabs auto-connect once ready), and run `/gemini <task>`. End-to-end live testing was performed on macOS; Windows support shares the same architecture and is covered by cross-platform unit and PowerShell static tests. Use `./scripts/uninstall.sh` (macOS) or `.\scripts\uninstall.ps1` (Windows) to remove the managed installation.

Runs inside an isolated, read-only, `--network none` Docker container with mutual-HMAC pairing and per-frame signatures. Licensed under GPL-3.0-or-later, derived from Eyad-Eladawy/antigravity-universal-ai-bridge v2.2.1 ([LICENSE](LICENSE) · [Attribution](NOTICE)).
