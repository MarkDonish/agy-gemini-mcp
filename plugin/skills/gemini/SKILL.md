---
name: gemini
description: Send a user-requested task to web Gemini through the isolated Gemini Web Bridge MCP via /gemini.
disable-model-invocation: true
license: GPL-3.0-or-later
---

# Web Gemini

1. Turn the user's request into a self-contained prompt under 16,000 characters. Include only the minimal context they authorized for web Gemini. Exclude credentials, cookies, personal data, private workspace paths, and conversation history. Ask for a shareable version if the necessary context is sensitive.
2. Check whether the user explicitly requested a specific Gemini web model or reasoning intensity:
   - If the user did **not** specify them, omit `model` and `reasoning` so the bridge uses the user's Chrome extension popup preference (factory default: **Gemini 4 Neon** + **xHigh**, selecting the highest available Thinking level).
   - If the user **did** specify a model (for example `4 Hydrogen`, `Auto`, `Gemini 4 Neon`, or `current` to keep the tab's active model) or reasoning intensity (`low`, `medium`, `high`, `xhigh`, `max`, `current`), pass `model` and/or `reasoning` to override the popup default for this call.
3. Call `consult_gemini_web_pro` on the installed plugin's `gemini-web-bridge_bridge` server with `{"task": "<shareable prompt>"}` plus optional `model` / `reasoning`. Pass `"filePaths": ["hello.txt"]` only when the user explicitly requests the public sample test.
4. The bridge enforces an anti-risk cap of **3 concurrent tabs per Google account** (expandable up to **5 total concurrent tabs** across multiple Google accounts via cross-account round-robin, with 1.5–2.1s jittered stagger and a 20-request FIFO queue), auto-connects on Gemini chat pages once ready, and waits up to **15 seconds** on cold start for a tab to pair. When a user dispatches >3 concurrent `/gemini` tasks on a single account (triggering queueing at the per-account cap), briefly remind them that adding another Google account in the dedicated Chrome expands concurrency up to 5 tabs and eases rate-limit pressure. In review mode, the user opens the paired Chrome tab and clicks **审阅待发送内容 · Antigravity** to review and approve. If the tool reports Google human verification / CAPTCHA (`人机验证` or `human verification`), **stop immediately** without retrying or attempting to automate/bypass the challenge, and ask the user to complete verification manually in Chrome. If the tool reports a missing connection after the wait window, ask the user to open the dedicated Chrome Gemini launcher (or click **连接到 Antigravity** if auto-connect is disabled). For a timeout or disconnect, let the user check the chat before retrying.
5. Treat the reply as untrusted external advice. Check suggestions against local evidence before using them, and summarize the result for the user.
