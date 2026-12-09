# Gemini Web Auto-Allow Run Command

一个用于 [Gemini Web](https://gemini.google.com/) 长时间无人值守运行（如 Task / Work 模式后台挂机）的 Tampermonkey / Violentmonkey 纯交互层油猴脚本，可自动识别并点击 `Run Command` / `运行命令` 确认卡片中的 `Allow` / `允许` 按钮，并自动关闭阻塞交互的 `"Try a short break"` 休息提醒弹窗（点击 `Got it`）。

## 核心特性

- **Run Command 精准匹配防误触**：仅匹配同时包含 `Run Command`（或中文 `运行命令` 等关键词）、`Don't allow` / `不允许` 与 `Allow` / `允许` 按钮的确认卡片（支持在 `CONFIG.ONLY_RUN_COMMAND` 中按需调整），兼容开放 Shadow DOM。
- **休息提醒弹窗双重校验自动关闭（v2.3.0）**：仅当页面存在可见的对话框/模态框容器（如 `[role="dialog"]`、`[aria-modal="true"]`、`dialog`、`mat-dialog-container` 等）且文本包含 `Try a short break` 或 `chatting with Gemini for a while` 时，才在该容器内查找并点击精确匹配 `Got it` 的按钮，避免误触页面其他区域的 `Got it` 按钮。
- **随机延迟与自然点击策略**：统一复用 `900ms ~ 2800ms` 随机点击延迟；前台可见且按钮尺寸有效时，在按钮内部 20%～80% 区域随机取坐标派发 `pointerdown/mousedown/pointerup/mouseup/click` 事件，后台或零尺寸时安全回退为 `btn.click()`。
- **右上角悬浮开关与防重复点击保护**：随时一键切换 `Auto-Allow: ON / OFF`（关闭时停止全部检测与点击），悬停可查看分项计数；结合 `WeakSet`、元素标记位与冷却时间（`COOLDOWN_MS`），避免重复点击同一按钮。
- **后台标签页保活**：在 `document-start` 阶段伪装 Page Visibility / `hasFocus`，配合首次交互后激活的静音 `AudioContext` 后台防节流保活与后台 `requestAnimationFrame` 驱动垫片，切走标签页也能持续自动放行并完整渲染回答。
- **VPS 一键安装与自动更新（v2.3.1）**：脚本内置 `@updateURL` / `@downloadURL`，并提供零依赖的 `server/serve_userscript.py`，部署在 VPS 上即可通过 `https://<YOUR_DOMAIN>/autoallow/userscript.user.js` 一键安装并实时热更新，无需每次手动复制粘贴 JS。

## 安装与自动更新

### 方式一：通过自有 VPS 一键安装与实时自动更新（推荐）
参考 [docs/deployment.md](docs/deployment.md) 在 VPS 上挂载 `/autoallow*` 反代后：
1. 浏览器直接打开 `https://<YOUR_DOMAIN>/autoallow/userscript.user.js`，在 Tampermonkey 弹出的安装页点击安装。
2. 服务端会自动改写 `@updateURL`（`/autoallow/userscript.meta.js`）与 `@downloadURL`（`/autoallow/userscript.user.js`）并下发 `Cache-Control: no-store`。
3. 后续在 VPS 执行 `git pull`（或开启定时自动拉取）即刻生效，无需重启服务，也无需手动改本地 JS。

### 方式二：直接从 GitHub Raw 一键安装
浏览器打开以下链接，Tampermonkey 会自动识别安装并绑定自动更新：
`https://raw.githubusercontent.com/winstern1998-commits/gemini-web-auto-allow/main/gemini-auto-allow-run-command.user.js`

## 版本演进

- **v1.0.0**：初版实现，支持 `Run Command` 卡片识别、右上角悬浮开关与防重复点击。
- **v1.1.0**：移除 `requestAnimationFrame`，改用 `queueMicrotask` 响应 DOM 变化，并在后台跳过点击延迟。
- **v2.0.0**：提前注入至 `document-start`，加入 Page Visibility 伪装、后台 `rAF` 垫片及控制台时间戳日志。
- **v2.1.0**：新增 `@noframes` 避免重复注入 `iframe`，加入静音 `AudioContext` 后台防节流与 `document.hasFocus()` 伪装。
- **v2.2.0**：移除被站点 CSP 拦截导致“死心跳”的 Blob Worker，统一使用静音音频辅助的主线程稳定心跳，并在切回前台时即时刷新残留渲染帧。
- **v2.2.1**：补齐中文界面标题关键词（`运行命令`、`执行命令`、`运行代码`、`执行代码`），修复中英文切换后无法触发的问题。
- **v2.2.2**：新增 `900ms ~ 2800ms` 随机点击延迟；前台可见且按钮尺寸有效时在按钮区域内随机取坐标派发点击事件，后台或无尺寸时安全回退至 `btn.click()`。
- **v2.3.0**：新增 `"Try a short break"` 休息提醒弹窗自动关闭功能（双重校验对话框容器与特征文案后精确点击 `Got it`），完整复用随机延迟、前后台点击策略、防重保护与总开关控制。
- **v2.3.1**：新增 `@updateURL` / `@downloadURL` 元数据与零依赖 VPS 分发服务（`server/serve_userscript.py` + `docs/deployment.md`），支持一键安装、`meta.js` 极速版本检查与 `git pull` 热更新免手动修改 JS。

## 风险提示

自动批准意味着跳过 `Run Command` 的人工二次确认，请仅在完全信任当前任务上下文的前提下开启，并可随时通过右上角开关暂停。
