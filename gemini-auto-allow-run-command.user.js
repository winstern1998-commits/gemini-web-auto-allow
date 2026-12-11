// ==UserScript==
// @name         Gemini Web Auto-Allow Run Command
// @namespace    https://github.com/winstern1998-commits/gemini-web-auto-allow
// @version      2.5.1
// @description  在 Gemini Web 页面自动点击 Run Command / 运行命令 的 Allow / 允许 按钮，并自动关闭 "Try a short break" 休息提醒弹窗（点击 Got it）；支持中英文界面、随机延迟与按钮内随机坐标点击、静音 AudioContext 后台保活与防重复点击保护
// @author       winstern1998-commits
// @homepageURL  https://github.com/winstern1998-commits/gemini-web-auto-allow
// @updateURL    https://raw.githubusercontent.com/winstern1998-commits/gemini-web-auto-allow/main/gemini-auto-allow-run-command.user.js
// @downloadURL  https://raw.githubusercontent.com/winstern1998-commits/gemini-web-auto-allow/main/gemini-auto-allow-run-command.user.js
// @match        https://gemini.google.com/*
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const pageDoc = pageWin.document;

  const CONFIG = {
    STORAGE_KEY: 'gemini_auto_allow_enabled_v1',
    DEFAULT_ENABLED: true,
    STORAGE_KEY_AUTO_SCROLL: 'gemini_auto_scroll_enabled_v1',
    DEFAULT_AUTO_SCROLL_ENABLED: true,
    STORAGE_KEY_LOCK_NEON: 'gemini_auto_lock_neon_v1',
    DEFAULT_LOCK_NEON_ENABLED: true,
    // 点 Allow 前检测模型是否为 Hydrogen，若是则自动切回 Neon
    MODE_PICKER_BUTTON_SELECTOR: 'button[data-test-id="bard-mode-menu-button"]',
    MODE_SWITCH_TIMEOUT_MS: 1500,
    // Neon 达 5h 限额被锁灰时，暂停放行 Allow 并每 60 秒复查一次（避免每秒闪烁弹窗）
    NEON_LOCKED_RETRY_MS: 60000,
    // 自动点击回到底部按钮（Scroll to bottom）的冷却间隔（毫秒）
    SCROLL_BOTTOM_COOLDOWN_MS: 1200,
    SCROLL_BOTTOM_SELECTORS: 'button.back-to-bottom-fab, button[aria-label="Scroll to bottom"], button[aria-label="滚动到底部"]',
    // 仅放行 Run Command / 运行命令 确认框；如想放行所有类型确认框，可改为 false
    ONLY_RUN_COMMAND: true,
    // 是否自动关闭 "Try a short break" 休息提醒弹窗（点击 Got it）
    ENABLE_BREAK_MODAL_DISMISS: true,
    // 开启后台保活（静音 AudioContext 防节流 + Visibility/Focus 伪装 + 后台 rAF 驱动）
    ENABLE_BACKGROUND_KEEPALIVE: true,
    // 随机点击延迟区间（毫秒），让确认间隔更接近真人节奏
    CLICK_DELAY_MIN_MS: 900,
    CLICK_DELAY_MAX_MS: 2800,
    // MutationObserver 扫描节流间隔（毫秒）
    SCAN_THROTTLE_MS: 100,
    // 防重复点击冷却时间（毫秒）
    COOLDOWN_MS: 1200,
    // 兜底扫描间隔（毫秒）
    FALLBACK_POLL_MS: 1000,
    // 后台 rAF 驱动间隔（毫秒）
    BACKGROUND_RAF_INTERVAL_MS: 50,
    // Run Command 允许/拒绝按钮精确文案（忽略大小写和首尾空格）
    ALLOW_LABELS: ['allow', '允许'],
    DENY_LABELS: ["don't allow", 'do not allow', '不允许', '拒绝'],
    // 支持中英文界面的命令执行标题关键词
    RUN_COMMAND_KEYWORDS: ['run command', '运行命令', '执行命令', '运行代码', '执行代码'],
    // 休息提醒弹窗双重校验配置（弹窗容器选择器 + 特征文案 + 精确按钮文案）
    BREAK_MODAL_SELECTORS: '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog, mat-dialog-container, .cdk-overlay-pane',
    BREAK_MODAL_KEYWORDS: ['try a short break', 'chatting with gemini for a while'],
    BREAK_MODAL_BUTTON_LABELS: ['got it'],
  };

  function timeTag() {
    const d = new Date();
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  }

  function logInfo(msg) {
    console.info(`[Gemini Auto-Allow ${timeTag()}] ${msg}`);
  }

  function randomInt(min, max) {
    const low = Math.min(min, max);
    const high = Math.max(min, max);
    return Math.floor(low + Math.random() * (high - low + 1));
  }

  // =========================================================================
  // 1. 保存真实的 Page Visibility 读取器与原生 rAF
  // =========================================================================
  const docProto = pageWin.Document && pageWin.Document.prototype;
  const nativeHiddenDesc = docProto ? Object.getOwnPropertyDescriptor(docProto, 'hidden') : null;
  const nativeHasFocus = docProto && docProto.hasFocus ? docProto.hasFocus : null;
  const nativeRAF = pageWin.requestAnimationFrame.bind(pageWin);
  const nativeCancelRAF = pageWin.cancelAnimationFrame.bind(pageWin);

  let realHiddenState = nativeHiddenDesc && nativeHiddenDesc.get
    ? Boolean(nativeHiddenDesc.get.call(pageDoc))
    : false;

  function isRealHidden() {
    try {
      if (nativeHiddenDesc && nativeHiddenDesc.get) {
        return Boolean(nativeHiddenDesc.get.call(pageDoc));
      }
    } catch {
      // ignore
    }
    return realHiddenState;
  }

  // =========================================================================
  // 2. 静音 AudioContext 后台防节流（首次点击/按键后激活，无任何 CSP 报错）
  // =========================================================================
  let audioCtx = null;
  let audioKeepAliveState = 'pending-gesture';

  function ensureSilentAudioKeepAlive() {
    if (!CONFIG.ENABLE_BACKGROUND_KEEPALIVE) return;
    const AudioCtx = pageWin.AudioContext || pageWin.webkitAudioContext;
    if (!AudioCtx) {
      audioKeepAliveState = 'unsupported';
      return;
    }

    try {
      if (!audioCtx) {
        audioCtx = new AudioCtx();
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        gain.gain.value = 0.00001;
        osc.frequency.value = 1;
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().then(() => {
          audioKeepAliveState = audioCtx.state;
          logInfo(`静音 AudioContext 保活已激活 (${audioKeepAliveState})`);
        }).catch(() => {
          audioKeepAliveState = 'suspended';
        });
      } else {
        audioKeepAliveState = audioCtx.state;
      }
    } catch {
      audioKeepAliveState = 'blocked';
    }
  }

  function installGestureUnlock() {
    const unlock = () => {
      ensureSilentAudioKeepAlive();
      if (audioCtx && audioCtx.state === 'running') {
        pageWin.removeEventListener('pointerdown', unlock, true);
        pageWin.removeEventListener('keydown', unlock, true);
      }
    };
    pageWin.addEventListener('pointerdown', unlock, true);
    pageWin.addEventListener('keydown', unlock, true);
  }

  // =========================================================================
  // 3. 主线程稳定心跳（移除被站点 CSP 禁止的 Blob Worker，彻底杜绝死心跳）
  // =========================================================================
  const tickListeners = new Set();

  function initHeartbeat() {
    pageWin.setInterval(() => {
      for (const fn of tickListeners) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    }, CONFIG.BACKGROUND_RAF_INTERVAL_MS);
  }

  // =========================================================================
  // 4. 页面可见性与焦点伪装 + 永不丢失回调的后台 rAF 驱动垫片
  // =========================================================================
  let flushPendingBgRaf = () => {};

  function installBackgroundKeepAlive() {
    if (!CONFIG.ENABLE_BACKGROUND_KEEPALIVE) return;

    const pendingBgRaf = new Map();
    let nextSyntheticId = 100000000;

    flushPendingBgRaf = () => {
      if (pendingBgRaf.size === 0) return;
      const batch = Array.from(pendingBgRaf.entries());
      pendingBgRaf.clear();
      const ts = pageWin.performance ? pageWin.performance.now() : Date.now();
      for (const [, cb] of batch) {
        try {
          cb(ts);
        } catch {
          // 忽略页面自身回调异常
        }
      }
    };

    tickListeners.add(flushPendingBgRaf);

    const blockVisibilityEvent = (ev) => {
      realHiddenState = isRealHidden();
      ev.stopImmediatePropagation();
      if (!realHiddenState) {
        flushPendingBgRaf();
        if (enabled || autoScrollEnabled) {
          queueMicrotask(() => scanAndApprove(true));
        }
      }
    };

    try {
      pageDoc.addEventListener('visibilitychange', blockVisibilityEvent, true);
      pageDoc.addEventListener('webkitvisibilitychange', blockVisibilityEvent, true);
      pageWin.addEventListener('visibilitychange', blockVisibilityEvent, true);
      pageWin.addEventListener('blur', (ev) => ev.stopImmediatePropagation(), true);
    } catch {
      // ignore
    }

    try {
      if (docProto) {
        Object.defineProperty(docProto, 'hidden', { configurable: true, get: () => false });
        Object.defineProperty(docProto, 'visibilityState', { configurable: true, get: () => 'visible' });
        Object.defineProperty(docProto, 'webkitHidden', { configurable: true, get: () => false });
        Object.defineProperty(docProto, 'webkitVisibilityState', { configurable: true, get: () => 'visible' });
        if (nativeHasFocus) {
          docProto.hasFocus = () => true;
        }
      }
    } catch (err) {
      logInfo(`Visibility/Focus 伪装受限: ${err && err.message ? err.message : err}`);
    }

    try {
      pageWin.requestAnimationFrame = function patchedRAF(cb) {
        if (typeof cb !== 'function') return 0;
        if (!isRealHidden()) {
          return nativeRAF(cb);
        }
        const id = ++nextSyntheticId;
        pendingBgRaf.set(id, cb);
        return id;
      };

      pageWin.cancelAnimationFrame = function patchedCancelRAF(id) {
        if (pendingBgRaf.has(id)) {
          pendingBgRaf.delete(id);
          return;
        }
        return nativeCancelRAF(id);
      };
    } catch (err) {
      logInfo(`rAF 后台驱动垫片安装失败: ${err && err.message ? err.message : err}`);
    }
  }

  // =========================================================================
  // 5. 状态持久化与初始化
  // =========================================================================
  let enabled = loadBoolState(CONFIG.STORAGE_KEY, CONFIG.DEFAULT_ENABLED);
  let autoScrollEnabled = loadBoolState(CONFIG.STORAGE_KEY_AUTO_SCROLL, CONFIG.DEFAULT_AUTO_SCROLL_ENABLED);
  let lockNeonEnabled = loadBoolState(CONFIG.STORAGE_KEY_LOCK_NEON, CONFIG.DEFAULT_LOCK_NEON_ENABLED);
  let autoAllowCount = 0;
  let runCommandCount = 0;
  let breakModalCount = 0;
  let scrollBottomCount = 0;
  let neonSwitchCount = 0;
  let neonBlockedUntil = 0;
  let neonLimitHint = '';
  let lastClickTime = 0;
  let lastScrollClickTime = 0;
  let lastScanTime = 0;
  let lastPollTime = 0;
  let scanQueued = false;
  const clickedButtons = new WeakSet();
  const pendingButtons = new WeakMap();

  function loadBoolState(key, defaultVal) {
    try {
      if (typeof GM_getValue === 'function') {
        return Boolean(GM_getValue(key, defaultVal));
      }
      const saved = pageWin.localStorage.getItem(key);
      return saved === null ? defaultVal : saved === 'true';
    } catch {
      return defaultVal;
    }
  }

  function saveBoolState(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
      pageWin.localStorage.setItem(key, String(value));
    } catch {
      // ignore
    }
  }

  initHeartbeat();
  installBackgroundKeepAlive();
  installGestureUnlock();

  // =========================================================================
  // 6. DOM 扫描、双重校验、随机坐标点击与防重复点击
  // =========================================================================
  function normalizeText(text) {
    return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function isElementUsable(el, allowBackgroundAnimationZero) {
    if (!el || !el.isConnected) return false;
    const style = pageWin.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    if (!allowBackgroundAnimationZero) {
      if (style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
    }
    return true;
  }

  function isClickableButton(el, allowBg) {
    if (!isElementUsable(el, allowBg)) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function isAlreadyHandled(btn) {
    if (
      clickedButtons.has(btn) ||
      Boolean(btn.dataset && btn.dataset.geminiAutoAllowed === '1')
    ) {
      return true;
    }
    const pendingSince = pendingButtons.get(btn);
    if (pendingSince !== undefined) {
      // 如果 setTimeout 因后台强节流迟迟未触发，超时后释放卡死锁以便立即补点
      if (Date.now() - pendingSince <= CONFIG.CLICK_DELAY_MAX_MS + 1500) {
        return true;
      }
      pendingButtons.delete(btn);
    }
    return false;
  }

  function queryAllDeep(selector, root = pageDoc) {
    const results = [];
    const stack = [root];

    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node.querySelectorAll !== 'function') continue;

      const matched = node.querySelectorAll(selector);
      for (const el of matched) {
        results.push(el);
      }

      const allElements = node.querySelectorAll('*');
      for (const el of allElements) {
        if (el.shadowRoot) {
          stack.push(el.shadowRoot);
        }
      }
    }
    return results;
  }

  function getParentElementCrossingShadow(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    if (root && root instanceof ShadowRoot && root.host) {
      return root.host;
    }
    return null;
  }

  function isTargetRunCommandAllowButton(btn, allowBg) {
    if (!isClickableButton(btn, allowBg)) return false;

    const btnText = normalizeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label'));
    if (!CONFIG.ALLOW_LABELS.includes(btnText)) return false;

    let current = getParentElementCrossingShadow(btn);
    let depth = 0;

    while (current && depth < 14) {
      if (current === pageDoc.body || current === pageDoc.documentElement) {
        break;
      }

      const buttonsInContainer = queryAllDeep('button, [role="button"]', current);
      const hasDenyButton = buttonsInContainer.some((other) => {
        if (other === btn || !isElementUsable(other, allowBg)) return false;
        const otherText = normalizeText(
          other.innerText || other.textContent || other.getAttribute('aria-label')
        );
        return CONFIG.DENY_LABELS.includes(otherText);
      });

      if (hasDenyButton) {
        const containerText = normalizeText(current.innerText || current.textContent);
        if (!CONFIG.ONLY_RUN_COMMAND) {
          return true;
        }
        const hasRunCommand = CONFIG.RUN_COMMAND_KEYWORDS.some((kw) => containerText.includes(kw));
        if (hasRunCommand) {
          return true;
        }
      }

      current = getParentElementCrossingShadow(current);
      depth += 1;
    }

    return false;
  }

  // 双重校验防误触：
  // 1) 存在可见的对话框/模态框容器，且文本包含 "Try a short break" 或 "chatting with Gemini for a while"
  // 2) 仅在该容器范围内查找可见且文本精确匹配 "Got it"（忽略首尾空格与大小写）的按钮
  function findBreakModalDismissButton(allowBg) {
    if (!CONFIG.ENABLE_BREAK_MODAL_DISMISS) return null;

    const containers = queryAllDeep(CONFIG.BREAK_MODAL_SELECTORS);
    for (const container of containers) {
      if (!isElementUsable(container, allowBg)) continue;

      const modalText = normalizeText(container.innerText || container.textContent);
      const isBreakModal = CONFIG.BREAK_MODAL_KEYWORDS.some((kw) => modalText.includes(kw));
      if (!isBreakModal) continue;

      const modalButtons = queryAllDeep('button, [role="button"]', container);
      for (const btn of modalButtons) {
        if (isAlreadyHandled(btn)) continue;
        if (!isClickableButton(btn, allowBg)) continue;

        const btnText = normalizeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label'));
        if (CONFIG.BREAK_MODAL_BUTTON_LABELS.includes(btnText)) {
          return btn;
        }
      }
    }

    return null;
  }

  // 前台可见且按钮有正常尺寸时，在按钮内部随机取坐标派发点击；后台或无尺寸时兜底 btn.click()
  function dispatchClick(btn, bgNow) {
    try {
      const rect = btn.getBoundingClientRect();
      if (!bgNow && rect.width > 4 && rect.height > 4) {
        const clientX = rect.left + rect.width * (0.2 + Math.random() * 0.6);
        const clientY = rect.top + rect.height * (0.2 + Math.random() * 0.6);
        const screenX = (pageWin.screenX || 0) + clientX;
        const screenY = (pageWin.screenY || 0) + clientY;

        const baseInit = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: pageWin,
          clientX,
          clientY,
          screenX,
          screenY,
          button: 0,
        };

        if (typeof pageWin.PointerEvent === 'function') {
          btn.dispatchEvent(new pageWin.PointerEvent('pointerdown', { ...baseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
        }
        btn.dispatchEvent(new pageWin.MouseEvent('mousedown', { ...baseInit, buttons: 1 }));
        if (typeof pageWin.PointerEvent === 'function') {
          btn.dispatchEvent(new pageWin.PointerEvent('pointerup', { ...baseInit, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
        }
        btn.dispatchEvent(new pageWin.MouseEvent('mouseup', { ...baseInit, buttons: 0 }));
        btn.dispatchEvent(new pageWin.MouseEvent('click', { ...baseInit, buttons: 0, detail: 1 }));

        return `coords(${Math.round(clientX)}, ${Math.round(clientY)})`;
      }
    } catch {
      // 坐标事件派发异常时安全回退
    }

    btn.click();
    return 'native-click';
  }

  function getCurrentModePickerInfo() {
    const modeBtn = pageDoc.querySelector(CONFIG.MODE_PICKER_BUTTON_SELECTOR);
    if (!modeBtn || !modeBtn.isConnected) return { modeBtn: null, modelName: '' };
    const primaryEl = modeBtn.querySelector('.picker-primary-text');
    const primaryText = normalizeText(primaryEl ? (primaryEl.textContent || primaryEl.innerText) : '');
    const ariaLabel = normalizeText(modeBtn.getAttribute('aria-label') || '');
    const modelName = primaryText || ariaLabel;
    return { modeBtn, modelName };
  }

  // 返回 { status: 'available' | 'locked' | 'not-found', item, hint }
  function inspectNeonMenuItem(allowBg) {
    const containers = queryAllDeep('.cdk-overlay-pane, [role="menu"], .mat-mdc-menu-panel');
    for (const container of containers) {
      if (!isElementUsable(container, allowBg)) continue;
      const items = queryAllDeep('[role="menuitem"], [role="menuitemradio"], button.mat-mdc-menu-item, button', container);
      for (const item of items) {
        const text = normalizeText(item.innerText || item.textContent || item.getAttribute('aria-label'));
        const isNeonCandidate =
          (text.includes('neon') && !text.includes('hydrogen')) ||
          text.includes('deeper analysis');
        if (!isNeonCandidate) continue;

        const contentEl = item.querySelector('gem-menu-item-content');
        const sublabelEl = item.querySelector('.sublabel');
        const sublabelText = (sublabelEl ? (sublabelEl.textContent || sublabelEl.innerText) : '').trim();
        const isDisabled =
          Boolean(item.disabled) ||
          item.getAttribute('aria-disabled') === 'true' ||
          item.classList.contains('disabled') ||
          Boolean(contentEl && contentEl.classList.contains('disabled')) ||
          normalizeText(sublabelText).includes('limit resets') ||
          text.includes('limit resets');

        if (isDisabled) {
          return { status: 'locked', item, hint: sublabelText || 'Limit reached' };
        }
        if (isClickableButton(item, allowBg)) {
          return { status: 'available', item, hint: '' };
        }
      }
    }
    return { status: 'not-found', item: null, hint: '' };
  }

  function closeModePickerMenu(modeBtn) {
    try {
      if (modeBtn && modeBtn.getAttribute('aria-expanded') === 'true') {
        modeBtn.click();
      } else {
        pageDoc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
    } catch {
      // ignore
    }
  }

  // 在点击 Allow 之前检测模型：
  // - 若当前已是 Neon：立即放行
  // - 若当前为 Hydrogen 且 Neon 可选：自动切回 Neon 后放行
  // - 若 Neon 已达限额被锁灰（disabled / Limit resets）：收起菜单并返回 neon-locked，严禁在 Hydrogen 下点 Allow！
  function ensureNeonBeforeAllow(allowBg) {
    if (!lockNeonEnabled) return Promise.resolve({ ok: true, status: 'disabled', hint: '' });
    const { modeBtn, modelName } = getCurrentModePickerInfo();
    if (!modeBtn) return Promise.resolve({ ok: true, status: 'no-picker', hint: '' });
    if (!modelName.includes('hydrogen')) {
      if (neonLimitHint) {
        neonLimitHint = '';
        neonBlockedUntil = 0;
        updateToggleUI();
      }
      return Promise.resolve({ ok: true, status: 'already-ok:' + modelName, hint: '' });
    }

    return new Promise((resolve) => {
      let settled = false;
      let menuObserver = null;
      let timerId = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (menuObserver) {
          try { menuObserver.disconnect(); } catch {}
          menuObserver = null;
        }
        if (timerId !== null) {
          try { pageWin.clearTimeout(timerId); } catch {}
          timerId = null;
        }
        resolve(result);
      };

      const checkMenu = () => {
        const info = inspectNeonMenuItem(allowBg);
        if (info.status === 'locked') {
          closeModePickerMenu(modeBtn);
          finish({ ok: false, status: 'neon-locked', hint: info.hint });
          return true;
        }
        if (info.status === 'available' && info.item) {
          try {
            info.item.click();
            neonSwitchCount += 1;
            neonLimitHint = '';
            neonBlockedUntil = 0;
            updateToggleUI();
            logInfo(`点 Allow 前检测到模型掉为 Hydrogen，已自动切回 Neon（第 ${neonSwitchCount} 次 | 真实后台: ${allowBg}）`);
            finish({ ok: true, status: 'switched-to-neon', hint: '' });
            return true;
          } catch {
            closeModePickerMenu(modeBtn);
            finish({ ok: false, status: 'click-error', hint: 'Switch click error' });
            return true;
          }
        }
        return false;
      };

      try {
        menuObserver = new MutationObserver(() => {
          if (!settled) checkMenu();
        });
        menuObserver.observe(pageDoc.body, { childList: true, subtree: true });
      } catch {
        // ignore
      }

      timerId = pageWin.setTimeout(() => {
        if (settled) return;
        if (checkMenu()) return;
        closeModePickerMenu(modeBtn);
        finish({ ok: false, status: 'timeout', hint: 'Neon unavailable' });
      }, CONFIG.MODE_SWITCH_TIMEOUT_MS);

      try {
        modeBtn.click();
      } catch {
        finish({ ok: false, status: 'open-error', hint: 'Picker open error' });
        return;
      }

      queueMicrotask(() => {
        if (!settled) checkMenu();
      });
    });
  }

  async function executeClick(btn, delayMs, actionType) {
    pendingButtons.delete(btn);

    if (!enabled) return;
    const bgNow = isRealHidden();
    if (!btn.isConnected || !isClickableButton(btn, bgNow)) return;
    if (clickedButtons.has(btn)) return;
    if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') return;

    const clickNow = Date.now();
    if (clickNow - lastClickTime < CONFIG.COOLDOWN_MS) return;

    // 若 Lock Neon 已进入限额退避窗口，暂停点击 Allow（等限额恢复或人工关闭 Lock Neon）
    if (actionType === 'run-command' && lockNeonEnabled && clickNow < neonBlockedUntil) {
      return;
    }

    clickedButtons.add(btn);
    if (btn.dataset) {
      btn.dataset.geminiAutoAllowed = '1';
    }
    lastClickTime = clickNow;

    if (actionType === 'run-command' && lockNeonEnabled) {
      const neonRes = await ensureNeonBeforeAllow(bgNow);
      if (!neonRes.ok) {
        // 撤销已点击标记，保留 Allow 按钮待限额恢复或用户关闭 Lock Neon 后再放行
        clickedButtons.delete(btn);
        if (btn.dataset) {
          delete btn.dataset.geminiAutoAllowed;
        }
        neonLimitHint = neonRes.hint || 'Neon locked';
        neonBlockedUntil = Date.now() + CONFIG.NEON_LOCKED_RETRY_MS;
        updateToggleUI();
        logInfo(
          `[Lock Neon 拦截] 检测到 Neon 已锁灰/不可用（${neonLimitHint}），已暂停点击 Allow 防止回退到 Hydrogen；60s 后自动复查（或关闭 Lock Neon 立即放行）`
        );
        return;
      }
      if (!enabled || !btn.isConnected || !isClickableButton(btn, isRealHidden())) return;
    }

    const clickMode = dispatchClick(btn, isRealHidden());
    autoAllowCount += 1;
    if (actionType === 'break-modal') {
      breakModalCount += 1;
      updateToggleUI();
      logInfo(
        `Dismissed "Try a short break" modal（第 ${breakModalCount} 次 | 总计: ${autoAllowCount} | 延迟: ${delayMs}ms | 方式: ${clickMode} | 真实后台: ${bgNow} | 音频保活: ${audioKeepAliveState}）`
      );
    } else {
      runCommandCount += 1;
      updateToggleUI();
      logInfo(
        `已自动点击 Allow/允许（第 ${runCommandCount} 次 | 总计: ${autoAllowCount} | 延迟: ${delayMs}ms | 方式: ${clickMode} | 真实后台: ${bgNow} | 音频保活: ${audioKeepAliveState}）`
      );
    }
  }

  function findScrollToBottomButton(allowBg) {
    if (!autoScrollEnabled) return null;
    const candidates = queryAllDeep(CONFIG.SCROLL_BOTTOM_SELECTORS);
    for (const btn of candidates) {
      if (!btn || !btn.isConnected) continue;
      // Gemini 通过 .visible 类控制 back-to-bottom-fab 显隐；非 visible 说明已在底部
      if (btn.classList && btn.classList.contains('back-to-bottom-fab') && !btn.classList.contains('visible')) {
        continue;
      }
      if (!isClickableButton(btn, allowBg)) continue;
      return btn;
    }
    return null;
  }

  function isInsideSidebar(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest('bard-sidenav, side-navigation-v2, mat-sidenav, nav, aside, [role="navigation"]')
    );
  }

  function findChatScrollContainer() {
    // 1. 优先从当前会话消息节点（model-response / user-query）向上查找所属滚动容器，严格排除左侧导航栏
    const anchor = pageDoc.querySelector('model-response, user-query');
    let cur = anchor ? anchor.parentElement : null;
    let depth = 0;
    while (cur && cur !== pageDoc.body && depth < 14) {
      if (isInsideSidebar(cur)) break;
      const style = pageWin.getComputedStyle(cur);
      const oy = style.overflowY;
      if (
        (cur.tagName === 'INFINITE-SCROLLER' || oy === 'auto' || oy === 'scroll') &&
        cur.scrollHeight - cur.clientHeight > 40
      ) {
        return cur;
      }
      cur = cur.parentElement;
      depth += 1;
    }

    // 2. 兜底：仅在主聊天容器（chat-window / main）内部查找，绝不触碰左侧边栏的 infinite-scroller
    const chatRoot = pageDoc.querySelector('chat-window, main');
    if (chatRoot && !isInsideSidebar(chatRoot)) {
      const candidates = chatRoot.querySelectorAll('infinite-scroller, [data-test-id="chat-history-container"]');
      for (const el of candidates) {
        if (isInsideSidebar(el)) continue;
        if (el.scrollHeight - el.clientHeight > 40) {
          return el;
        }
      }
    }
    return null;
  }

  function triggerScrollToBottom(btn, allowBg) {
    if (!autoScrollEnabled) return;
    const now = Date.now();
    if (now - lastScrollClickTime < CONFIG.SCROLL_BOTTOM_COOLDOWN_MS) return;

    if (btn && btn.isConnected) {
      lastScrollClickTime = now;
      try {
        btn.click();
        scrollBottomCount += 1;
        updateToggleUI();
        logInfo(`已自动点击回到底部按钮（第 ${scrollBottomCount} 次 | 真实后台: ${allowBg}）`);
      } catch {
        // ignore
      }
      return;
    }

    // 兜底：后台标签页有时不渲染 .back-to-bottom-fab.visible，直接将聊天滚动容器拉到底部
    const scroller = findChatScrollContainer();
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 80) {
      lastScrollClickTime = now;
      try {
        scroller.scrollTop = scroller.scrollHeight;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
        scrollBottomCount += 1;
        updateToggleUI();
        logInfo(`已直接将聊天容器滚到底部（第 ${scrollBottomCount} 次 | 真实后台: ${allowBg}）`);
      } catch {
        // ignore
      }
    }
  }

  function triggerActionClick(btn, actionType) {
    if (!enabled) return;
    if (isAlreadyHandled(btn)) return;

    const now = Date.now();
    if (now - lastClickTime < CONFIG.COOLDOWN_MS) return;

    pendingButtons.set(btn, now);
    // 后台且静音音频保活未激活时，绕过易被浏览器 60s 强节流的 setTimeout，改用微任务立即点击
    if (isRealHidden() && audioKeepAliveState !== 'running') {
      queueMicrotask(() => executeClick(btn, 0, actionType));
      return;
    }

    const delayMs = randomInt(CONFIG.CLICK_DELAY_MIN_MS, CONFIG.CLICK_DELAY_MAX_MS);
    pageWin.setTimeout(() => executeClick(btn, delayMs, actionType), delayMs);
  }

  function scanAndApprove(force = false) {
    scanQueued = false;
    if ((!enabled && !autoScrollEnabled) || !pageDoc.body) return;

    const now = Date.now();
    if (!force && now - lastScanTime < CONFIG.SCAN_THROTTLE_MS) return;
    lastScanTime = now;

    const allowBg = isRealHidden();

    // 自动回到底部（独立开关，默认开启；不占用 Allow 冷却）
    if (autoScrollEnabled) {
      const scrollBtn = findScrollToBottomButton(allowBg);
      triggerScrollToBottom(scrollBtn, allowBg);
    }

    if (!enabled) return;

    // 优先处理遮挡交互的 "Try a short break" 休息提醒弹窗
    const breakDismissBtn = findBreakModalDismissButton(allowBg);
    if (breakDismissBtn) {
      triggerActionClick(breakDismissBtn, 'break-modal');
      return;
    }

    // 检测并处理 Run Command / 运行命令 确认卡片
    const buttons = queryAllDeep('button, [role="button"]');
    for (const btn of buttons) {
      if (isAlreadyHandled(btn)) continue;

      if (isTargetRunCommandAllowButton(btn, allowBg)) {
        triggerActionClick(btn, 'run-command');
        break;
      }
    }
  }

  function scheduleScan() {
    if ((!enabled && !autoScrollEnabled) || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => scanAndApprove(false));
  }

  // =========================================================================
  // 7. 右上角悬浮开关 UI
  // =========================================================================
  let toggleButtonEl = null;
  let statusDotEl = null;
  let statusTextEl = null;
  let scrollToggleButtonEl = null;
  let scrollDotEl = null;
  let scrollTextEl = null;
  let neonToggleButtonEl = null;
  let neonDotEl = null;
  let neonTextEl = null;

  function buildPillButton(id) {
    const btn = pageDoc.createElement('button');
    btn.id = id;
    btn.type = 'button';
    Object.assign(btn.style, {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '8px',
      padding: '6px 12px',
      borderRadius: '999px',
      border: '1px solid rgba(255, 255, 255, 0.16)',
      backgroundColor: 'rgba(28, 29, 34, 0.9)',
      color: '#f1f3f4',
      fontSize: '12px',
      fontWeight: '500',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.28)',
      backdropFilter: 'blur(8px)',
      userSelect: 'none',
      transition: 'transform 0.15s ease, opacity 0.15s ease, border-color 0.15s ease',
    });

    const dot = pageDoc.createElement('span');
    Object.assign(dot.style, {
      width: '8px',
      height: '8px',
      borderRadius: '50%',
      display: 'inline-block',
      flexShrink: '0',
    });

    const text = pageDoc.createElement('span');
    btn.appendChild(dot);
    btn.appendChild(text);

    btn.addEventListener('mouseenter', () => {
      btn.style.opacity = '1';
      btn.style.transform = 'translateY(-1px)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.opacity = '0.92';
      btn.style.transform = 'translateY(0)';
    });
    return { btn, dot, text };
  }

  function createToggleUI() {
    if (!pageDoc.body || pageDoc.getElementById('gemini-auto-allow-panel')) return;

    const panel = pageDoc.createElement('div');
    panel.id = 'gemini-auto-allow-panel';
    Object.assign(panel.style, {
      position: 'fixed',
      top: '70px',
      right: '20px',
      zIndex: '2147483647',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'flex-end',
      gap: '6px',
    });

    const allowPill = buildPillButton('gemini-auto-allow-toggle');
    allowPill.btn.addEventListener('click', () => {
      enabled = !enabled;
      saveBoolState(CONFIG.STORAGE_KEY, enabled);
      ensureSilentAudioKeepAlive();
      updateToggleUI();
      if (enabled) {
        scanAndApprove(true);
      }
    });

    const scrollPill = buildPillButton('gemini-auto-scroll-toggle');
    scrollPill.btn.addEventListener('click', () => {
      autoScrollEnabled = !autoScrollEnabled;
      saveBoolState(CONFIG.STORAGE_KEY_AUTO_SCROLL, autoScrollEnabled);
      ensureSilentAudioKeepAlive();
      updateToggleUI();
      if (autoScrollEnabled) {
        lastScrollClickTime = 0;
        scanAndApprove(true);
      }
    });

    const neonPill = buildPillButton('gemini-auto-lock-neon-toggle');
    neonPill.btn.addEventListener('click', () => {
      lockNeonEnabled = !lockNeonEnabled;
      saveBoolState(CONFIG.STORAGE_KEY_LOCK_NEON, lockNeonEnabled);
      neonBlockedUntil = 0;
      neonLimitHint = '';
      ensureSilentAudioKeepAlive();
      updateToggleUI();
      if (enabled) {
        scanAndApprove(true);
      }
    });

    panel.appendChild(allowPill.btn);
    panel.appendChild(scrollPill.btn);
    panel.appendChild(neonPill.btn);

    toggleButtonEl = allowPill.btn;
    statusDotEl = allowPill.dot;
    statusTextEl = allowPill.text;
    scrollToggleButtonEl = scrollPill.btn;
    scrollDotEl = scrollPill.dot;
    scrollTextEl = scrollPill.text;
    neonToggleButtonEl = neonPill.btn;
    neonDotEl = neonPill.dot;
    neonTextEl = neonPill.text;

    updateToggleUI();
    pageDoc.body.appendChild(panel);
  }

  function updateToggleUI() {
    if (toggleButtonEl && statusDotEl && statusTextEl) {
      toggleButtonEl.title = `点击切换自动放行与休息提醒关闭（Run Command: ${runCommandCount} | Break Modal: ${breakModalCount}）`;
      if (enabled) {
        statusDotEl.style.backgroundColor = '#34a853';
        statusDotEl.style.boxShadow = '0 0 6px rgba(52, 168, 83, 0.8)';
        toggleButtonEl.style.borderColor = 'rgba(52, 168, 83, 0.55)';
        statusTextEl.textContent = `Auto-Allow: ON (${autoAllowCount})`;
      } else {
        statusDotEl.style.backgroundColor = '#9aa0a6';
        statusDotEl.style.boxShadow = 'none';
        toggleButtonEl.style.borderColor = 'rgba(255, 255, 255, 0.16)';
        statusTextEl.textContent = `Auto-Allow: OFF (${autoAllowCount})`;
      }
    }

    if (scrollToggleButtonEl && scrollDotEl && scrollTextEl) {
      scrollToggleButtonEl.title = `自动点击 Scroll to bottom 回到底部（已触发: ${scrollBottomCount} 次；想往上翻看历史消息时点击关闭）`;
      if (autoScrollEnabled) {
        scrollDotEl.style.backgroundColor = '#60a5fa';
        scrollDotEl.style.boxShadow = '0 0 6px rgba(96, 165, 250, 0.8)';
        scrollToggleButtonEl.style.borderColor = 'rgba(96, 165, 250, 0.55)';
        scrollTextEl.textContent = `Auto-Scroll: ON (${scrollBottomCount})`;
      } else {
        scrollDotEl.style.backgroundColor = '#9aa0a6';
        scrollDotEl.style.boxShadow = 'none';
        scrollToggleButtonEl.style.borderColor = 'rgba(255, 255, 255, 0.16)';
        scrollTextEl.textContent = `Auto-Scroll: OFF (${scrollBottomCount})`;
      }
    }

    if (neonToggleButtonEl && neonDotEl && neonTextEl) {
      if (lockNeonEnabled && neonLimitHint) {
        neonToggleButtonEl.title = `Neon 已达限额（${neonLimitHint}），已暂停自动 Allow；每 60s 复查，或点击关闭 Lock Neon 改用 Hydrogen 立即放行`;
        neonDotEl.style.backgroundColor = '#f59e0b';
        neonDotEl.style.boxShadow = '0 0 6px rgba(245, 158, 11, 0.9)';
        neonToggleButtonEl.style.borderColor = 'rgba(245, 158, 11, 0.75)';
        neonTextEl.textContent = `Lock Neon: LIMIT`;
      } else if (lockNeonEnabled) {
        neonToggleButtonEl.title = `点 Allow 前若检测到模型掉为 Hydrogen，自动切回 Neon；若 Neon 达限额锁灰则暂停放行（已切回: ${neonSwitchCount} 次）`;
        neonDotEl.style.backgroundColor = '#a78bfa';
        neonDotEl.style.boxShadow = '0 0 6px rgba(167, 139, 250, 0.8)';
        neonToggleButtonEl.style.borderColor = 'rgba(167, 139, 250, 0.55)';
        neonTextEl.textContent = `Lock Neon: ON (${neonSwitchCount})`;
      } else {
        neonToggleButtonEl.title = `Lock Neon 已关闭，允许在当前模型下直接放行（历史切回: ${neonSwitchCount} 次）`;
        neonDotEl.style.backgroundColor = '#9aa0a6';
        neonDotEl.style.boxShadow = 'none';
        neonToggleButtonEl.style.borderColor = 'rgba(255, 255, 255, 0.16)';
        neonTextEl.textContent = `Lock Neon: OFF (${neonSwitchCount})`;
      }
    }
  }

  function mountObserver() {
    if (!pageDoc.body) return;
    createToggleUI();

    const observer = new MutationObserver(() => {
      if (!pageDoc.getElementById('gemini-auto-allow-panel') && pageDoc.body) {
        createToggleUI();
      }
      scheduleScan();
    });

    observer.observe(pageDoc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'style'],
    });

    tickListeners.add(() => {
      if (!enabled && !autoScrollEnabled) return;
      const now = Date.now();
      if (now - lastPollTime >= CONFIG.FALLBACK_POLL_MS) {
        lastPollTime = now;
        scanAndApprove(false);
      }
    });

    scanAndApprove(true);
    logInfo(
      `初始化完成（延迟: ${CONFIG.CLICK_DELAY_MIN_MS}~${CONFIG.CLICK_DELAY_MAX_MS}ms | 休息提醒自动关闭: ${CONFIG.ENABLE_BREAK_MODAL_DISMISS} | 音频保活: ${audioKeepAliveState}）`
    );
  }

  if (pageDoc.body) {
    mountObserver();
  } else {
    pageWin.addEventListener('DOMContentLoaded', mountObserver, { once: true });
  }
})();
