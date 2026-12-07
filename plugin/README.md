# Web Gemini Bridge

在 Antigravity App 中启用 **Web Gemini Bridge**，在专用 Chrome 窗口打开 Gemini，点击 **连接到 Antigravity**。连接后，在 Antigravity 输入 `/gemini 用中文解释二分查找`，并在 Chrome 中审阅和确认发送。插件也提供 `/gemini-web-bridge:gemini` 命令。

MCP 工具 `consult_gemini_web_pro` 接收任务文本和一个可选的公开样例 `hello.txt`。安装器生成本机配置、配对文件和启动器。本目录中的 `mcp_config.template.json` 供安装器渲染。

Enable the plugin in Antigravity App or a compatible Prism build, pair the installed Chrome extension, and invoke `/gemini <task>`. The extension defaults to reviewing each prompt before sending it.
