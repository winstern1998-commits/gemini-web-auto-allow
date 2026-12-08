# Gemini Web Auto-Allow Run Command

一个用于 [Gemini Web](https://gemini.google.com/) Work 模式的 Tampermonkey / Violentmonkey 油猴脚本，可自动识别并点击 `Run Command` 确认卡片中的 `Allow` 按钮，减少长任务执行过程中的人工中断。

## 核心特性

- **精准匹配防误触**：仅匹配同时包含 `Run Command`、`Don't allow` 与 `Allow` 按钮的确认卡片（支持在 `CONFIG.ONLY_RUN_COMMAND` 中按需调整），兼容开放 Shadow DOM。
- **右上角悬浮开关与计数**：随时一键切换 `Auto-Allow: ON / OFF`，状态持久化保存，并实时显示当前会话自动放行次数。
- **防重复点击保护**：结合 `WeakSet`、元素标记位与全局冷却时间（`COOLDOWN_MS`），避免重渲染触发多次点击。
- **后台标签页保活（v2.2.0）**：在 `document-start` 阶段伪装 Page Visibility / `hasFocus`，配合首次交互后激活的静音 `AudioContext` 后台防节流保活与后台 `requestAnimationFrame` 驱动垫片，切走标签页也能持续自动放行并完整渲染回答。

## 安装与使用

1. 安装浏览器扩展 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)。
2. 新建脚本，将本仓库中的 [`gemini-auto-allow-run-command.user.js`](./gemini-auto-allow-run-command.user.js) 全文复制并保存。
3. 硬刷新 `https://gemini.google.com/`，右上角出现 `Auto-Allow: ON (0)` 悬浮开关即生效。
4. 在页面任意位置点击一次（或正常发一条消息）即可自动解锁静音 `AudioContext` 后台保活。

## 版本演进

- **v1.0.0**：初版实现，支持 `Run Command` 卡片识别、右上角悬浮开关与防重复点击。
- **v1.1.0**：移除 `requestAnimationFrame`，改用 `queueMicrotask` 响应 DOM 变化，并在后台跳过点击延迟。
- **v2.0.0**：提前注入至 `document-start`，加入 Page Visibility 伪装、后台 `rAF` 垫片及控制台时间戳日志。
- **v2.1.0**：新增 `@noframes` 避免重复注入 `iframe`，加入静音 `AudioContext` 后台防节流与 `document.hasFocus()` 伪装。
- **v2.2.0**：移除被站点 CSP 拦截导致“死心跳”的 Blob Worker，统一使用静音音频辅助的主线程稳定心跳，并在切回前台时即时刷新残留渲染帧。
- **v2.2.1**：补齐中文界面标题关键词（`运行命令`、`执行命令`、`运行代码`、`执行代码`），修复中英文切换后无法触发的问题。
- **v2.2.2**：新增 `900ms ~ 2800ms` 随机点击延迟；前台可见且按钮尺寸有效时在按钮区域内随机取坐标派发点击事件，后台或无尺寸时安全回退至 `btn.click()`。

## 风险提示

自动批准意味着跳过 `Run Command` 的人工二次确认，请仅在完全信任当前任务上下文的前提下开启，并可随时通过右上角开关暂停。
