// ==UserScript==
// @name         Gemini Web Auto-Allow Run Command
// @namespace    https://gemini.google.com/
// @version      1.1.0
// @description  在 Gemini Web 页面自动点击 Run Command 确认卡片中的 Allow 按钮，支持后台标签页即时触发，带右上角悬浮开关与防重复点击保护
// @match        https://gemini.google.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONFIG = {
    STORAGE_KEY: 'gemini_auto_allow_enabled_v1',
    DEFAULT_ENABLED: true,
    ONLY_RUN_COMMAND: true,
    FOREGROUND_CLICK_DELAY_MS: 200,
    SCAN_THROTTLE_MS: 120,
    COOLDOWN_MS: 1200,
    FALLBACK_POLL_MS: 1500,
    ALLOW_LABELS: ['allow', '允许'],
    DENY_LABELS: ["don't allow", 'do not allow', '不允许', '拒绝'],
    RUN_COMMAND_KEYWORDS: ['run command'],
  };

  let enabled = loadEnabledState();
  let autoAllowCount = 0;
  let lastClickTime = 0;
  let lastScanTime = 0;
  let scanQueued = false;
  const clickedButtons = new WeakSet();
  const pendingButtons = new WeakSet();

  function loadEnabledState() {
    try {
      if (typeof GM_getValue === 'function') {
        return Boolean(GM_getValue(CONFIG.STORAGE_KEY, CONFIG.DEFAULT_ENABLED));
      }
      const saved = window.localStorage.getItem(CONFIG.STORAGE_KEY);
      return saved === null ? CONFIG.DEFAULT_ENABLED : saved === 'true';
    } catch {
      return CONFIG.DEFAULT_ENABLED;
    }
  }

  function saveEnabledState(value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(CONFIG.STORAGE_KEY, value);
        return;
      }
      window.localStorage.setItem(CONFIG.STORAGE_KEY, String(value));
    } catch {
      // ignore
    }
  }

  function normalizeText(text) {
    return (text || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isClickableButton(el) {
    if (!el || !isVisible(el)) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function queryAllDeep(selector, root = document) {
    const results = [];
    const stack = [root];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || typeof node.querySelectorAll !== 'function') continue;
      for (const el of node.querySelectorAll(selector)) results.push(el);
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) stack.push(el.shadowRoot);
      }
    }
    return results;
  }

  function getParentElementCrossingShadow(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    if (root && root instanceof ShadowRoot && root.host) return root.host;
    return null;
  }

  function isTargetRunCommandAllowButton(btn) {
    if (!isClickableButton(btn)) return false;
    const btnText = normalizeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label'));
    if (!CONFIG.ALLOW_LABELS.includes(btnText)) return false;

    let current = getParentElementCrossingShadow(btn);
    let depth = 0;
    while (current && depth < 12) {
      if (current === document.body || current === document.documentElement) break;
      const buttonsInContainer = queryAllDeep('button, [role="button"]', current);
      const hasDenyButton = buttonsInContainer.some((other) => {
        if (other === btn || !isVisible(other)) return false;
        const otherText = normalizeText(other.innerText || other.textContent || other.getAttribute('aria-label'));
        return CONFIG.DENY_LABELS.includes(otherText);
      });
      if (hasDenyButton) {
        const containerText = normalizeText(current.innerText || current.textContent);
        if (!CONFIG.ONLY_RUN_COMMAND) return true;
        if (CONFIG.RUN_COMMAND_KEYWORDS.some((kw) => containerText.includes(kw))) return true;
      }
      current = getParentElementCrossingShadow(current);
      depth += 1;
    }
    return false;
  }

  function executeClick(btn) {
    pendingButtons.delete(btn);
    if (!enabled) return;
    if (!btn.isConnected || !isClickableButton(btn)) return;
    if (clickedButtons.has(btn)) return;
    if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') return;

    const clickNow = Date.now();
    if (clickNow - lastClickTime < CONFIG.COOLDOWN_MS) return;

    clickedButtons.add(btn);
    if (btn.dataset) btn.dataset.geminiAutoAllowed = '1';
    lastClickTime = clickNow;

    btn.click();
    autoAllowCount += 1;
    updateToggleUI();
    console.info(`[Gemini Auto-Allow] 已自动点击 Run Command 的 Allow 按钮（本次会话第 ${autoAllowCount} 次，页面状态: ${document.visibilityState}）`);
  }

  function triggerAllowClick(btn) {
    if (!enabled) return;
    if (clickedButtons.has(btn) || pendingButtons.has(btn)) return;
    if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') return;
    if (Date.now() - lastClickTime < CONFIG.COOLDOWN_MS) return;

    pendingButtons.add(btn);
    if (document.hidden || CONFIG.FOREGROUND_CLICK_DELAY_MS <= 0) {
      queueMicrotask(() => executeClick(btn));
    } else {
      window.setTimeout(() => executeClick(btn), CONFIG.FOREGROUND_CLICK_DELAY_MS);
    }
  }

  function scanAndApprove(force = false) {
    scanQueued = false;
    if (!enabled) return;
    const now = Date.now();
    if (!force && now - lastScanTime < CONFIG.SCAN_THROTTLE_MS) return;
    lastScanTime = now;

    for (const btn of queryAllDeep('button, [role="button"]')) {
      if (clickedButtons.has(btn) || pendingButtons.has(btn)) continue;
      if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') continue;
      if (isTargetRunCommandAllowButton(btn)) {
        triggerAllowClick(btn);
        break;
      }
    }
  }

  function scheduleScan() {
    if (!enabled || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => scanAndApprove(false));
  }

  let toggleButtonEl = null;
  let statusDotEl = null;
  let statusTextEl = null;

  function createToggleUI() {
    if (document.getElementById('gemini-auto-allow-toggle')) return;
    const btn = document.createElement('button');
    btn.id = 'gemini-auto-allow-toggle';
    btn.type = 'button';
    btn.title = '点击切换是否自动批准 Gemini 的 Run Command 确认弹窗';
    Object.assign(btn.style, {
      position: 'fixed', top: '70px', right: '20px', zIndex: '2147483647',
      display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '7px 12px',
      borderRadius: '999px', border: '1px solid rgba(255, 255, 255, 0.16)',
      backgroundColor: 'rgba(28, 29, 34, 0.9)', color: '#f1f3f4', fontSize: '12px',
      fontWeight: '500', fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      cursor: 'pointer', boxShadow: '0 4px 12px rgba(0, 0, 0, 0.28)', backdropFilter: 'blur(8px)',
      userSelect: 'none', transition: 'transform 0.15s ease, opacity 0.15s ease, border-color 0.15s ease',
    });
    const dot = document.createElement('span');
    Object.assign(dot.style, { width: '8px', height: '8px', borderRadius: '50%', display: 'inline-block', flexShrink: '0' });
    const text = document.createElement('span');
    btn.appendChild(dot);
    btn.appendChild(text);
    btn.addEventListener('click', () => {
      enabled = !enabled;
      saveEnabledState(enabled);
      updateToggleUI();
      if (enabled) scanAndApprove(true);
    });
    toggleButtonEl = btn;
    statusDotEl = dot;
    statusTextEl = text;
    updateToggleUI();
    document.body.appendChild(btn);
  }

  function updateToggleUI() {
    if (!toggleButtonEl || !statusDotEl || !statusTextEl) return;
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

  function init() {
    createToggleUI();
    const observer = new MutationObserver(() => {
      if (!document.getElementById('gemini-auto-allow-toggle') && document.body) createToggleUI();
      scheduleScan();
    });
    observer.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'style'],
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && enabled) scanAndApprove(true);
    });
    window.setInterval(() => {
      if (enabled) scanAndApprove(false);
    }, CONFIG.FALLBACK_POLL_MS);
    scanAndApprove(true);
  }

  if (document.body) init();
  else window.addEventListener('DOMContentLoaded', init, { once: true });
})();
