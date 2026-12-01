// ==UserScript==
// @name         Gemini Web Auto-Allow Run Command
// @namespace    https://gemini.google.com/
// @version      1.0.0
// @description  在 Gemini Web 页面自动点击 Run Command 确认卡片中的 Allow 按钮，带右上角悬浮开关与防重复点击保护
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
    // 仅放行 Run Command 确认框；如后续想放行其他类型的确认框，可改为 false
    ONLY_RUN_COMMAND: true,
    // 检测到按钮后延迟点击（毫秒），避免动画/渲染未完成导致点击无效
    CLICK_DELAY_MS: 250,
    // 全局点击冷却时间（毫秒），防止同一弹窗在重渲染期间被重复触发
    COOLDOWN_MS: 1200,
    // 兜底轮询间隔（毫秒），防止部分 Shadow DOM 内部变更未触发外层 MutationObserver
    FALLBACK_POLL_MS: 1500,
    // 允许按钮的匹配文案（精确匹配，忽略大小写与首尾空格）
    ALLOW_LABELS: ['allow', '允许'],
    // 拒绝按钮的匹配文案（用于二次确认该卡片确实是权限确认框）
    DENY_LABELS: ["don't allow", 'do not allow', '不允许', '拒绝'],
    // Run Command 标题特征文案
    RUN_COMMAND_KEYWORDS: ['run command'],
  };

  let enabled = loadEnabledState();
  let autoAllowCount = 0;
  let lastClickTime = 0;
  let scanScheduled = false;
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
      // 忽略隐私模式或存储受限错误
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

  // 递归遍历常规 DOM 和开放的 Shadow DOM
  function queryAllDeep(selector, root = document) {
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

  // 向上查找确认卡片容器，并验证它同时包含拒绝按钮（以及 Run Command 特征）
  function isTargetRunCommandAllowButton(btn) {
    if (!isClickableButton(btn)) return false;

    const btnText = normalizeText(btn.innerText || btn.textContent || btn.getAttribute('aria-label'));
    if (!CONFIG.ALLOW_LABELS.includes(btnText)) return false;

    let current = getParentElementCrossingShadow(btn);
    let depth = 0;

    while (current && depth < 12) {
      if (current === document.body || current === document.documentElement) {
        break;
      }

      const buttonsInContainer = queryAllDeep('button, [role="button"]', current);
      const hasDenyButton = buttonsInContainer.some((other) => {
        if (other === btn || !isVisible(other)) return false;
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

  function triggerAllowClick(btn) {
    if (!enabled) return;
    if (clickedButtons.has(btn) || pendingButtons.has(btn)) return;
    if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') return;

    const now = Date.now();
    if (now - lastClickTime < CONFIG.COOLDOWN_MS) return;

    pendingButtons.add(btn);

    window.setTimeout(() => {
      pendingButtons.delete(btn);

      if (!enabled) return;
      if (!btn.isConnected || !isClickableButton(btn)) return;
      if (clickedButtons.has(btn)) return;
      if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') return;

      const clickNow = Date.now();
      if (clickNow - lastClickTime < CONFIG.COOLDOWN_MS) return;

      clickedButtons.add(btn);
      if (btn.dataset) {
        btn.dataset.geminiAutoAllowed = '1';
      }
      lastClickTime = clickNow;

      btn.click();
      autoAllowCount += 1;
      updateToggleUI();
      console.info(`[Gemini Auto-Allow] 已自动点击 Run Command 的 Allow 按钮（本次会话第 ${autoAllowCount} 次）`);
    }, CONFIG.CLICK_DELAY_MS);
  }

  function scanAndApprove() {
    scanScheduled = false;
    if (!enabled) return;

    const buttons = queryAllDeep('button, [role="button"]');
    for (const btn of buttons) {
      if (clickedButtons.has(btn) || pendingButtons.has(btn)) continue;
      if (btn.dataset && btn.dataset.geminiAutoAllowed === '1') continue;

      if (isTargetRunCommandAllowButton(btn)) {
        triggerAllowClick(btn);
        break;
      }
    }
  }

  function scheduleScan() {
    if (!enabled || scanScheduled) return;
    scanScheduled = true;
    window.requestAnimationFrame(scanAndApprove);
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
      position: 'fixed',
      top: '70px',
      right: '20px',
      zIndex: '2147483647',
      display: 'inline-flex',
      alignItems: 'center',
      gap: '8px',
      padding: '7px 12px',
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

    const dot = document.createElement('span');
    Object.assign(dot.style, {
      width: '8px',
      height: '8px',
      borderRadius: '50%',
      display: 'inline-block',
      flexShrink: '0',
    });

    const text = document.createElement('span');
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
    btn.addEventListener('click', () => {
      enabled = !enabled;
      saveEnabledState(enabled);
      updateToggleUI();
      if (enabled) {
        scheduleScan();
      }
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
      if (!document.getElementById('gemini-auto-allow-toggle') && document.body) {
        createToggleUI();
      }
      scheduleScan();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'class', 'style'],
    });

    window.setInterval(() => {
      if (enabled) {
        scanAndApprove();
      }
    }, CONFIG.FALLBACK_POLL_MS);

    scheduleScan();
  }

  if (document.body) {
    init();
  } else {
    window.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
