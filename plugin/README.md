# Web Gemini Bridge

在 Antigravity App 中启用 **Web Gemini Bridge**，在专用 Chrome 窗口打开 Gemini 对话页（扩展默认自动连接变绿，单账号锁定最多 3 页防风控，添加其他账号可扩至最多 5 页并行；也可在弹窗关闭自动连接改为手动点击 **连接到 Antigravity**）。连接后，在 Antigravity 输入 `/gemini 用中文解释二分查找`，并在 Chrome 中审阅和确认发送。插件也提供 `/gemini-web-bridge:gemini` 命令。

MCP 工具 `consult_gemini_web_pro` 接收任务文本和一个可选的公开样例 `hello.txt`。安装器生成本机配置、配对文件和防后台节流启动器。本目录中的 `mcp_config.template.json` 供安装器渲染。

Enable the plugin in Antigravity App or a compatible Prism build, open web Gemini in the dedicated Chrome launcher (auto-connects up to 3 concurrent tabs per account and up to 5 tabs across multiple accounts, toggleable in the popup), and invoke `/gemini <task>`. The extension defaults to reviewing each prompt before sending it.
