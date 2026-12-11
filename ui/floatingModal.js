/**
 * @fileoverview PsycheAtlas v1.3.0 清爽小手机（Mini-Phone）界面 + 高对比度可拖拽悬浮图标。
 *
 * 体验契约（参照 st-yuzi-phone 经过手机端实战验证的交互实现）：
 * 1. 高对比度 52px 圆形 SVG 悬浮图标，采用 Pointer Events（setPointerCapture + 6px 拖拽阈值）实现单手拖拽与轻点开关，默认开启且支持一键重置位置；
 * 2. 所有普通按钮统一采用原生 click 事件 + touch-action: manipulation，彻底根除手机端按钮点不动问题；
 * 3. 按当前 SillyTavern 聊天会话自动隔离人物名录，绝不将角色卡读取到界面，仅识别对话中出场的人物并比对世界书完善五层属性；
 * 4. 设置页内置「📚 索引当前世界书」与「🔍 自动索引可用模型名 (/models)」诊断按钮，所有操作均有实时状态反馈。
 */

import {
  GROSS_STAGES,
  GROSS_STAGE_KEYS,
  HEXACO_KEYS,
  HEXACO_SPECS,
  LIVE_STATE_KEYS,
  LIVE_STATE_SPECS,
  LONG_TERM_AFFECT_KEYS,
  LONG_TERM_AFFECT_SPECS,
  LOTS_SOURCES,
  NARRATIVE_THEMES,
  NARRATIVE_TONES,
  SDT_KEYS,
  SDT_SPECS,
  SOCIAL_RELATION_TYPES,
  SOCIAL_RELATION_TYPE_KEYS,
  TEMPERAMENT_KEYS,
  TEMPERAMENT_SPECS,
  VAILLANT_LEVELS,
  VAILLANT_LEVEL_KEYS,
  YOUNG_SCHEMA_TYPES,
  clamp,
  createId,
  normalizeCharacterProfile,
  normalizeSettings,
  round1,
} from '../core/schema.js';
import { buildLivePreview, synthesizeLiveProjection } from '../core/directorBuilder.js';
import { deriveMoodTag, selectAddressTerm } from '../core/livelinessEngine.js';
import { recomputeLotsDiscrepancies } from '../core/narrativeLots.js';

/** @type {(() => Promise<void>) | null} */
let externalOpenPhoneFn = null;
/** @type {(() => boolean) | null} */
let externalResetOrbPosFn = null;

const ORB_POS_STORAGE_KEY = 'pa_orb_pos_v2';
const ORB_SIZE = 52;
const ORB_DRAG_THRESHOLD = 6;

const ORB_SVG_MARKUP =
  '<svg class="pa-fab-orb-svg" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
  '<circle cx="14" cy="14" r="10.5" stroke="#ffffff" stroke-width="1.6" stroke-opacity="0.92"/>' +
  '<path d="M14 5.5V9.2M14 18.8V22.5M5.5 14H9.2M18.8 14H22.5" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-opacity="0.85"/>' +
  '<path d="M10.2 17.4L14 9.8L17.8 17.4L14 15.2L10.2 17.4Z" fill="#ffffff" fill-opacity="0.95"/>' +
  '<circle cx="14" cy="9.8" r="1.7" fill="#fde047"/>' +
  '<circle cx="10.2" cy="17.4" r="1.5" fill="#67e8f9"/>' +
  '<circle cx="17.8" cy="17.4" r="1.5" fill="#c4b5fd"/>' +
  '</svg>';

function el(tag, className = '', text = '') {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== '') n.textContent = text;
  return n;
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function fmtScore(n) {
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(1)) : '0';
}

function splitList(text) {
  return String(text || '')
    .split(/[,，、;；\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatClockNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * 参照 st-yuzi-phone：普通按钮统一使用原生 click + touch-action: manipulation，
 * 绝不在 touchend 上调用 preventDefault()，避免手机端滚动误触或吞掉点击事件。
 */
function bindMobileSafeTap(target, handler) {
  if (!target || typeof target.addEventListener !== 'function' || typeof handler !== 'function') return;
  if (target.classList) target.classList.add('pa-tap');
  target.addEventListener('click', (e) => {
    Promise.resolve()
      .then(() => handler(e))
      .catch((err) => {
        console.warn('[PsycheAtlas] UI handler error:', err);
      });
  });
}

export function resetFloatingOrbPosition() {
  if (typeof externalResetOrbPosFn === 'function') {
    return externalResetOrbPosFn();
  }
  return false;
}

export async function forceOpenAndResetModal() {
  const fn =
    typeof externalOpenPhoneFn === 'function'
      ? externalOpenPhoneFn
      : typeof globalThis !== 'undefined' && typeof globalThis.__PSYCHE_ATLAS_OPEN_PHONE__ === 'function'
        ? globalThis.__PSYCHE_ATLAS_OPEN_PHONE__
        : null;
  if (fn) {
    await fn();
  }
}

function createPrecisionSlider({
  label,
  min,
  max,
  step = 1,
  color = '#818cf8',
  hint = '',
  lockPath = null,
  onValue,
  onToggleLock,
}) {
  const card = el('div', 'pa-slider-card');
  const head = el('div', 'pa-slider-head');
  head.appendChild(el('span', 'pa-slider-name', label));

  const right = el('span', 'pa-slider-right');
  /** @type {HTMLButtonElement | null} */
  let lockBtn = null;
  if (lockPath) {
    lockBtn = /** @type {HTMLButtonElement} */ (el('button', 'pa-lock-btn', '🔓'));
    lockBtn.type = 'button';
    lockBtn.title = '单独锁定/解锁此项';
    bindMobileSafeTap(lockBtn, () => onToggleLock && onToggleLock(lockPath));
    right.appendChild(lockBtn);
  }

  const numInput = /** @type {HTMLInputElement} */ (el('input', 'pa-num-input'));
  numInput.type = 'number';
  numInput.min = String(min);
  numInput.max = String(max);
  numInput.step = String(step);
  numInput.style.color = color;
  right.appendChild(numInput);
  head.appendChild(right);

  const stepper = el('div', 'pa-stepper');
  const btnM5 = /** @type {HTMLButtonElement} */ (el('button', 'pa-step-btn', '-5'));
  btnM5.type = 'button';
  const btnM1 = /** @type {HTMLButtonElement} */ (el('button', 'pa-step-btn', '-1'));
  btnM1.type = 'button';
  const range = /** @type {HTMLInputElement} */ (el('input', 'pa-range'));
  range.type = 'range';
  range.min = String(min);
  range.max = String(max);
  range.step = String(step);
  range.style.accentColor = color;
  const btnP1 = /** @type {HTMLButtonElement} */ (el('button', 'pa-step-btn', '+1'));
  btnP1.type = 'button';
  const btnP5 = /** @type {HTMLButtonElement} */ (el('button', 'pa-step-btn', '+5'));
  btnP5.type = 'button';

  stepper.appendChild(btnM5);
  stepper.appendChild(btnM1);
  stepper.appendChild(range);
  stepper.appendChild(btnP1);
  stepper.appendChild(btnP5);

  card.appendChild(head);
  card.appendChild(stepper);
  if (hint) card.appendChild(el('div', 'pa-muted', hint));

  let currentVal = 0;
  const emit = (raw, debounce) => {
    const v = round1(clamp(raw, min, max, currentVal));
    currentVal = v;
    if (document.activeElement !== range) range.value = String(Math.round(v));
    if (document.activeElement !== numInput) numInput.value = fmtScore(v);
    onValue(v, debounce);
  };

  range.addEventListener('input', () => emit(Number(range.value), true));
  numInput.addEventListener('change', () => emit(Number(numInput.value), false));
  bindMobileSafeTap(btnM5, () => emit(currentVal - 5, true));
  bindMobileSafeTap(btnM1, () => emit(currentVal - 1, true));
  bindMobileSafeTap(btnP1, () => emit(currentVal + 1, true));
  bindMobileSafeTap(btnP5, () => emit(currentVal + 5, true));

  return {
    el: card,
    sync(val, isLocked = false) {
      currentVal = Number.isFinite(val) ? val : 0;
      if (document.activeElement !== range) range.value = String(Math.round(currentVal));
      if (document.activeElement !== numInput) numInput.value = fmtScore(currentVal);
      if (lockBtn) {
        card.classList.toggle('pa-slider-card-locked', isLocked);
        lockBtn.classList.toggle('pa-lock-btn-active', isLocked);
        lockBtn.textContent = isLocked ? '🔒' : '🔓';
      }
    },
  };
}

export function mountFloatingModal(controller) {
  if (typeof document === 'undefined' || !document.body || !controller) return false;
  const existingFab = document.getElementById('pa-fab-root');
  const existingModal = document.getElementById('pa-modal-backdrop');
  const hasActiveOpener =
    typeof externalOpenPhoneFn === 'function' ||
    (typeof globalThis !== 'undefined' && typeof globalThis.__PSYCHE_ATLAS_OPEN_PHONE__ === 'function');
  if (existingFab && existingModal && hasActiveOpener) return true;
  if (existingFab) existingFab.remove();
  const legacyFab = document.getElementById('pa-fab-host');
  if (legacyFab) legacyFab.remove();
  if (existingModal) existingModal.remove();

  // ==================== 1. 参照 st-yuzi-phone 的高对比度圆形 SVG 悬浮图标 ====================
  const fabRoot = el('div', 'pa-fab-root');
  fabRoot.id = 'pa-fab-root';

  const fabOrb = /** @type {HTMLButtonElement} */ (el('button', 'pa-fab-orb'));
  fabOrb.id = 'pa-fab-orb';
  fabOrb.type = 'button';
  fabOrb.title = 'PsycheAtlas 心象图谱（拖拽移动 / 点击打开）';
  fabOrb.setAttribute('aria-label', '打开 PsycheAtlas 心象小手机');
  fabOrb.innerHTML = ORB_SVG_MARKUP;

  const fabBadge = el('span', 'pa-fab-orb-badge pa-hidden', '0');
  fabOrb.appendChild(fabBadge);
  fabRoot.appendChild(fabOrb);
  document.body.appendChild(fabRoot);

  const getViewportSize = () => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const winW = vv && vv.width > 120 ? Math.round(vv.width) : typeof window !== 'undefined' && window.innerWidth > 120 ? window.innerWidth : 390;
    const winH = vv && vv.height > 160 ? Math.round(vv.height) : typeof window !== 'undefined' && window.innerHeight > 160 ? window.innerHeight : 720;
    return { winW, winH };
  };

  const constrainOrbPos = (x, y) => {
    const { winW, winH } = getViewportSize();
    const minX = 8;
    const maxX = Math.max(minX, winW - ORB_SIZE - 8);
    const minY = 54;
    const maxY = Math.max(minY, winH - ORB_SIZE - 68);
    return {
      left: Math.round(clamp(x, minX, maxX, maxX)),
      top: Math.round(clamp(y, minY, maxY, Math.round(winH * 0.36))),
    };
  };

  const getDefaultOrbPos = () => {
    const { winW, winH } = getViewportSize();
    return constrainOrbPos(winW - ORB_SIZE - 12, Math.round(winH * 0.36));
  };

  let orbPos = getDefaultOrbPos();
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ORB_POS_STORAGE_KEY) : null;
    if (raw) {
      const p = JSON.parse(raw);
      if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) {
        orbPos = constrainOrbPos(p.left, p.top);
      }
    }
  } catch {
    // ignore
  }

  const applyOrbState = (visible = true) => {
    orbPos = constrainOrbPos(orbPos.left, orbPos.top);
    if (document.body && fabRoot.parentElement !== document.body) {
      document.body.appendChild(fabRoot);
    }
    fabOrb.hidden = !visible;
    fabOrb.style.left = `${orbPos.left}px`;
    fabOrb.style.top = `${orbPos.top}px`;
    fabOrb.style.display = visible ? 'inline-flex' : 'none';
    fabOrb.setAttribute('aria-hidden', visible ? 'false' : 'true');
  };

  const handleViewportChange = () => {
    const s = normalizeSettings(controller.getRuntimeSnapshot().settings);
    applyOrbState(s.showFloatingHud !== false);
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('orientationchange', handleViewportChange);
    if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
      window.visualViewport.addEventListener('resize', handleViewportChange);
    }
  }

  externalResetOrbPosFn = () => {
    orbPos = getDefaultOrbPos();
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ORB_POS_STORAGE_KEY, JSON.stringify(orbPos));
      }
    } catch {
      // ignore
    }
    const s = normalizeSettings(controller.getRuntimeSnapshot().settings);
    applyOrbState(s.showFloatingHud !== false);
    return true;
  };

  applyOrbState(normalizeSettings(controller.getRuntimeSnapshot().settings).showFloatingHud !== false);

  // ==================== 2. 清爽小手机居中弹窗 ====================
  const modalBackdrop = el('div', 'pa-hud-root pa-hidden');
  modalBackdrop.id = 'pa-modal-backdrop';

  const phoneFrame = el('div', 'pa-phone-frame');
  phoneFrame.style.cssText =
    'width:min(392px,calc(100vw - 22px)) !important;height:min(82vh,690px) !important;max-height:calc(100vh - 24px) !important;' +
    'display:flex !important;flex-direction:column !important;overflow:hidden !important;' +
    'border-radius:30px !important;border:1.5px solid rgba(255,255,255,0.16) !important;' +
    'background:linear-gradient(175deg,rgba(15,23,42,0.97),rgba(17,24,39,0.98)) !important;' +
    'color:#f1f5f9 !important;box-shadow:0 26px 64px rgba(0,0,0,0.82),inset 0 1px 0 rgba(255,255,255,0.1) !important;' +
    'box-sizing:border-box !important;pointer-events:auto !important;';

  let modalOpenedAt = 0;

  const setModalOpen = (open) => {
    if (open) modalOpenedAt = Date.now();
    modalBackdrop.classList.toggle('pa-hidden', !open);
    if (open && document.body && document.body.lastElementChild !== modalBackdrop) {
      document.body.appendChild(modalBackdrop);
    }
    let topPx = 0;
    let leftPx = 0;
    let vpW = '100vw';
    let heightRules = 'height:100vh !important;height:100dvh !important;';
    if (open && typeof window !== 'undefined' && document.body) {
      try {
        const cs = window.getComputedStyle(document.body);
        const trapped =
          (cs.transform && cs.transform !== 'none') ||
          (cs.filter && cs.filter !== 'none') ||
          (cs.backdropFilter && cs.backdropFilter !== 'none');
        if (trapped) {
          const br = document.body.getBoundingClientRect();
          topPx = Math.round(-br.top);
          leftPx = Math.round(-br.left);
          vpW = `${window.innerWidth}px`;
          heightRules = `height:${window.innerHeight}px !important;`;
        }
      } catch {
        // ignore
      }
    }
    modalBackdrop.style.cssText =
      `position:fixed !important;top:${topPx}px !important;left:${leftPx}px !important;` +
      `width:${vpW} !important;${heightRules}` +
      'z-index:2147483646 !important;background:rgba(2,6,23,0.68) !important;' +
      'backdrop-filter:blur(6px) !important;padding:10px !important;box-sizing:border-box !important;' +
      'align-items:center !important;justify-content:center !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;' +
      `display:${open ? 'flex' : 'none'} !important;`;
  };
  setModalOpen(false);
  modalBackdrop.appendChild(phoneFrame);
  document.body.appendChild(modalBackdrop);

  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) {
      isOpen = false;
      setModalOpen(false);
    }
  });

  // --- 小手机顶部状态栏 ---
  const statusBar = el('div', 'pa-phone-statusbar');
  const clockEl = el('span', '', formatClockNow());
  const dynamicPill = el('span', 'pa-phone-pill');
  const pillDot = el('span', 'pa-phone-dot');
  const pillLabel = el('span', '', '心象运行中');
  dynamicPill.appendChild(pillDot);
  dynamicPill.appendChild(pillLabel);
  const btnClosePhone = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '×'));
  btnClosePhone.type = 'button';
  btnClosePhone.style.minWidth = '28px';
  btnClosePhone.style.minHeight = '28px';
  btnClosePhone.style.padding = '0';
  statusBar.appendChild(clockEl);
  statusBar.appendChild(dynamicPill);
  statusBar.appendChild(btnClosePhone);
  phoneFrame.appendChild(statusBar);

  // --- 小手机统一清爽导航栏 ---
  const navBar = el('div', 'pa-phone-nav');
  const navLeftWrap = el('div', 'pa-btn-row');
  const btnNavBack = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn pa-hidden', '‹ 返回'));
  btnNavBack.type = 'button';
  const navTitleEl = el('span', 'pa-phone-title', '心象图谱');
  navLeftWrap.appendChild(btnNavBack);
  navLeftWrap.appendChild(navTitleEl);

  const navRightWrap = el('div', 'pa-btn-row');
  const btnNavAdd = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '＋'));
  btnNavAdd.type = 'button';
  btnNavAdd.title = '手动添加人物';
  const btnNavSettings = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '⚙️ 设置'));
  btnNavSettings.type = 'button';
  const btnNavDelete = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn pa-hidden', '🗑️'));
  btnNavDelete.type = 'button';
  btnNavDelete.title = '移除当前人物';
  navRightWrap.appendChild(btnNavAdd);
  navRightWrap.appendChild(btnNavSettings);
  navRightWrap.appendChild(btnNavDelete);
  navBar.appendChild(navLeftWrap);
  navBar.appendChild(navRightWrap);
  phoneFrame.appendChild(navBar);

  // --- 顶部内联操作反馈条（确保每次点按钮都有清晰可见的即时响应） ---
  const inlineToast = el('div', 'pa-toast pa-hidden', '');
  inlineToast.id = 'pa-inline-toast';
  phoneFrame.appendChild(inlineToast);
  /** @type {ReturnType<typeof setTimeout> | null} */
  let toastTimer = null;
  const showToast = (msg, tone = 'info') => {
    if (!msg) return;
    inlineToast.textContent = String(msg);
    inlineToast.className = `pa-toast ${tone === 'ok' ? 'pa-toast-ok' : tone === 'err' ? 'pa-toast-err' : ''}`;
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      inlineToast.classList.add('pa-hidden');
      toastTimer = null;
    }, 4200);
  };

  // --- 小手机屏幕滚动内容区 ---
  const scrollWrap = el('div', 'pa-modal-scroll');
  phoneFrame.appendChild(scrollWrap);

  const viewHome = el('div', 'pa-stack');
  const viewDetail = el('div', 'pa-stack pa-hidden');
  const viewSettings = el('div', 'pa-stack pa-hidden');
  scrollWrap.appendChild(viewHome);
  scrollWrap.appendChild(viewDetail);
  scrollWrap.appendChild(viewSettings);

  // --- 底部小手机 Home 指示条（轻点返回首页） ---
  const homeBarWrap = el('div', 'pa-phone-homebar-wrap');
  homeBarWrap.appendChild(el('div', 'pa-phone-homebar'));
  phoneFrame.appendChild(homeBarWrap);

  // ==================== 1. 小手机首页（按当前聊天自动隔离，绝不读取角色卡到界面） ====================
  const chatHeaderRow = el('div', 'pa-row-between');
  const chatScopePill = el('span', 'pa-chat-pill', '💬 当前聊天 · 自动隔离');
  const homeActionRow = el('div', 'pa-btn-row');
  const btnPurgeNonPerson = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-phone-icon-btn pa-tap', '🧹 清理非人名')
  );
  btnPurgeNonPerson.type = 'button';
  btnPurgeNonPerson.style.fontSize = '11px';
  btnPurgeNonPerson.style.minHeight = '28px';
  const btnScanDialogue = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-phone-icon-btn pa-tap', '🔎 扫描出场人物')
  );
  btnScanDialogue.type = 'button';
  btnScanDialogue.style.fontSize = '11px';
  btnScanDialogue.style.minHeight = '28px';
  homeActionRow.appendChild(btnPurgeNonPerson);
  homeActionRow.appendChild(btnScanDialogue);
  chatHeaderRow.appendChild(chatScopePill);
  chatHeaderRow.appendChild(homeActionRow);
  viewHome.appendChild(chatHeaderRow);

  const addFormCard = el('div', 'pa-card pa-hidden');
  addFormCard.appendChild(el('div', 'pa-section-title', '手动添加人物档案（当前聊天）'));
  const enrollInput = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  enrollInput.type = 'text';
  enrollInput.placeholder = '输入对话中出现的人物名称…';
  const enrollLoreWrap = el('label', 'pa-switch');
  const chkEnrollLore = /** @type {HTMLInputElement} */ (el('input'));
  chkEnrollLore.type = 'checkbox';
  chkEnrollLore.checked = true;
  enrollLoreWrap.appendChild(chkEnrollLore);
  enrollLoreWrap.appendChild(el('span', '', '自动比对世界书建立五层维度'));
  const enrollBtns = el('div', 'pa-btn-grid');
  const btnConfirmEnroll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '确认添加'));
  btnConfirmEnroll.type = 'button';
  const btnCancelEnroll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '取消'));
  btnCancelEnroll.type = 'button';
  enrollBtns.appendChild(btnConfirmEnroll);
  enrollBtns.appendChild(btnCancelEnroll);
  addFormCard.appendChild(enrollInput);
  addFormCard.appendChild(enrollLoreWrap);
  addFormCard.appendChild(enrollBtns);
  viewHome.appendChild(addFormCard);

  const emptyPhoneBox = el('div', 'pa-empty-phone');
  emptyPhoneBox.appendChild(el('div', 'pa-empty-avatar', '🧭'));
  emptyPhoneBox.appendChild(el('div', 'pa-empty-title', '当前聊天暂无出场人物'));
  emptyPhoneBox.appendChild(
    el('div', 'pa-muted', '不会读取角色卡；对话中出现具名人物后会自动识别导入并比对世界书，或点击下方按钮扫描。'),
  );
  const btnEmptyScan = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary', '🔎 扫描本段对话出场人物')
  );
  btnEmptyScan.type = 'button';
  const btnEmptyManualAdd = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '＋ 手动添加人物'));
  btnEmptyManualAdd.type = 'button';
  emptyPhoneBox.appendChild(btnEmptyScan);
  emptyPhoneBox.appendChild(btnEmptyManualAdd);
  viewHome.appendChild(emptyPhoneBox);

  const rosterListBox = el('div', 'pa-stack pa-hidden');
  viewHome.appendChild(rosterListBox);

  // ==================== 2. 人物五层性格维度详情页（点进人物才展示） ====================
  const tabsStrip = el('div', 'pa-tabs-strip');
  const TAB_DEFS = [
    { id: 'live', label: '实时' },
    { id: 'traits', label: '气质特质' },
    { id: 'adapt', label: '适应机制' },
    { id: 'narr5p', label: '叙事5P' },
    { id: 'lots', label: 'LOTS' },
    { id: 'projection', label: '心声行动' },
  ];
  /** @type {Record<string, { btn: HTMLButtonElement, body: HTMLElement }>} */
  const detailTabs = {};
  for (const t of TAB_DEFS) {
    const b = /** @type {HTMLButtonElement} */ (el('button', 'pa-tab-btn', t.label));
    b.type = 'button';
    const body = el('div', 'pa-stack pa-hidden');
    tabsStrip.appendChild(b);
    viewDetail.appendChild(body);
    detailTabs[t.id] = { btn: b, body };
  }
  viewDetail.insertBefore(tabsStrip, detailTabs.live.body);

  const switchDetailTab = (id) => {
    for (const t of TAB_DEFS) {
      detailTabs[t.id].btn.classList.toggle('pa-tab-btn-active', t.id === id);
      detailTabs[t.id].body.classList.toggle('pa-hidden', t.id !== id);
    }
    scrollWrap.scrollTop = 0;
  };
  for (const t of TAB_DEFS) bindMobileSafeTap(detailTabs[t.id].btn, () => switchDetailTab(t.id));
  switchDetailTab('live');

  // --- 状态变量 ---
  let isOpen = false;
  /** @type {'home' | 'detail' | 'settings'} */
  let currentView = 'home';
  /** @type {string | null} */
  let selectedCharKey = null;
  /** @type {any} */
  let draftProfile = null;
  /** @type {Array<any>} */
  let cachedChars = [];
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;

  const openDetailByKey = (charKey) => {
    const target = cachedChars.find((c) => c.characterKey === charKey);
    if (!target) return;
    selectedCharKey = target.characterKey;
    draftProfile = normalizeCharacterProfile(target);
    setView('detail');
    renderDetail();
  };

  const setView = (v) => {
    currentView = v;
    viewHome.classList.toggle('pa-hidden', v !== 'home');
    viewDetail.classList.toggle('pa-hidden', v !== 'detail');
    viewSettings.classList.toggle('pa-hidden', v !== 'settings');

    btnNavBack.classList.toggle('pa-hidden', v === 'home');
    btnNavAdd.classList.toggle('pa-hidden', v !== 'home');
    btnNavSettings.classList.toggle('pa-hidden', v !== 'home');
    btnNavDelete.classList.toggle('pa-hidden', v !== 'detail');

    if (v === 'home') navTitleEl.textContent = '心象图谱';
    else if (v === 'settings') navTitleEl.textContent = '设置与 API';
    else if (v === 'detail') navTitleEl.textContent = draftProfile?.characterName || '人物维度';

    scrollWrap.scrollTop = 0;
  };

  function mutateSelected(mutator, debounce = true, options = {}) {
    if (!selectedCharKey || !draftProfile) return;
    mutator(draftProfile);
    draftProfile.lots.discrepancies = recomputeLotsDiscrepancies(draftProfile.lots.records);
    const shouldRefreshProj = options.refreshProjection !== false;
    if (shouldRefreshProj) {
      const synth = synthesizeLiveProjection(draftProfile);
      draftProfile.liveProjection = {
        innerThought: synth.innerThought,
        nextBehavior: synth.nextBehavior,
        updatedAt: Date.now(),
        source: 'local',
        manualOverride: false,
      };
    }
    renderDetail();

    const targetKey = selectedCharKey;
    const commit = () => {
      controller.updateCharacterFromUI(
        targetKey,
        (d) => {
          mutator(d);
          return d;
        },
        { refreshProjection: shouldRefreshProj },
      );
    };
    if (!debounce) {
      commit();
      return;
    }
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      commit();
    }, 150);
  }

  const handleToggleLock = async (path) => {
    if (!selectedCharKey) return;
    await controller.togglePathLock(selectedCharKey, path);
    await refreshPhone();
  };

  // --- 详情页 Tab 1：实时状态与每轮注入预览 ---
  const previewCard = el('div', 'pa-preview-box');
  const previewHead = el('div', 'pa-row-between');
  previewHead.appendChild(el('span', 'pa-section-title', '每轮随消息发送的心理指令预览'));
  const btnToggleRaw = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '原文'));
  btnToggleRaw.type = 'button';
  btnToggleRaw.style.minHeight = '24px';
  btnToggleRaw.style.fontSize = '11px';
  previewHead.appendChild(btnToggleRaw);
  previewCard.appendChild(previewHead);
  const injectStatusBanner = el('div', 'pa-status-banner', '⏳ 等待发送消息时自动随输入注入主模型（depth=1）');
  previewCard.appendChild(injectStatusBanner);
  const previewLinesBox = el('div', 'pa-stack');
  previewLinesBox.style.gap = '4px';
  const rawPromptPre = el('pre', 'pa-code-preview pa-hidden', '');
  previewCard.appendChild(previewLinesBox);
  previewCard.appendChild(rawPromptPre);
  bindMobileSafeTap(btnToggleRaw, () => rawPromptPre.classList.toggle('pa-hidden'));
  detailTabs.live.body.appendChild(previewCard);

  const lockCard = el('div', 'pa-card');
  const swCharLockWrap = el('label', 'pa-switch');
  const chkCharLock = /** @type {HTMLInputElement} */ (el('input'));
  chkCharLock.type = 'checkbox';
  swCharLockWrap.appendChild(chkCharLock);
  swCharLockWrap.appendChild(el('span', '', '🔒 纯手动锁定（冻结 AI 自动增减此人物数值）'));
  const lockBtns = el('div', 'pa-btn-grid');
  const btnInjectNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '⚡ 立即生效到下一句'));
  btnInjectNow.type = 'button';
  const btnUnlockAll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '🔓 解除全部锁'));
  btnUnlockAll.type = 'button';
  lockBtns.appendChild(btnInjectNow);
  lockBtns.appendChild(btnUnlockAll);
  lockCard.appendChild(swCharLockWrap);
  lockCard.appendChild(lockBtns);
  detailTabs.live.body.appendChild(lockCard);

  const liveAffectCard = el('div', 'pa-card');
  liveAffectCard.appendChild(el('div', 'pa-section-title', '瞬时情绪脉冲'));
  /** @type {Record<string, ReturnType<typeof createPrecisionSlider>>} */
  const liveSliders = {};
  for (const k of LIVE_STATE_KEYS) {
    const sp = LIVE_STATE_SPECS[k];
    const s = createPrecisionSlider({
      label: `${sp.icon} ${sp.label}`,
      min: sp.min,
      max: sp.max,
      color: sp.color,
      lockPath: `state.${k}`,
      onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.state[k] = v; }, deb),
      onToggleLock: handleToggleLock,
    });
    liveSliders[k] = s;
    liveAffectCard.appendChild(s.el);
  }
  detailTabs.live.body.appendChild(liveAffectCard);

  const sdtCard = el('div', 'pa-card');
  sdtCard.appendChild(el('div', 'pa-section-title', 'SDT 三大基本心理需求（满足 / 受挫）'));
  /** @type {Record<string, ReturnType<typeof createPrecisionSlider>>} */
  const sdtSliders = {};
  for (const k of SDT_KEYS) {
    const sp = SDT_SPECS[k];
    const s = createPrecisionSlider({
      label: sp.label,
      min: sp.min,
      max: sp.max,
      color: sp.color,
      lockPath: `state.sdt.${k}`,
      onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.state.sdt[k] = v; }, deb),
      onToggleLock: handleToggleLock,
    });
    sdtSliders[k] = s;
    sdtCard.appendChild(s.el);
  }
  detailTabs.live.body.appendChild(sdtCard);

  const sceneEnvCard = el('div', 'pa-card');
  sceneEnvCard.appendChild(el('div', 'pa-section-title', '当前场景环境阻力与支持'));
  const sliderFriction = createPrecisionSlider({
    label: '场景阻力',
    min: 0,
    max: 100,
    color: '#f43f5e',
    lockPath: 'layer5.sceneFriction',
    onValue: (v, deb) => mutateSelected((d) => { d.layer5_ecology5p.sceneFriction = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const sliderSupport = createPrecisionSlider({
    label: '可用支持',
    min: 0,
    max: 100,
    color: '#34d399',
    lockPath: 'layer5.availableSupport',
    onValue: (v, deb) => mutateSelected((d) => { d.layer5_ecology5p.availableSupport = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  sceneEnvCard.appendChild(sliderFriction.el);
  sceneEnvCard.appendChild(sliderSupport.el);
  detailTabs.live.body.appendChild(sceneEnvCard);

  // --- 详情页 Tab 2：第 1 层气质 + 第 2 层 HEXACO ---
  const l1Card = el('div', 'pa-card');
  l1Card.appendChild(el('div', 'pa-section-title', '第 1 层 · 生物与气质基底（rRST + Rothbart）'));
  /** @type {Record<string, ReturnType<typeof createPrecisionSlider>>} */
  const tempSliders = {};
  for (const k of TEMPERAMENT_KEYS) {
    const sp = TEMPERAMENT_SPECS[k];
    const s = createPrecisionSlider({
      label: sp.label,
      min: 0,
      max: 100,
      color: sp.color,
      hint: `0=${sp.low} ↔ 100=${sp.high}`,
      lockPath: `layer1.${k}`,
      onValue: (v, deb) => mutateSelected((d) => { d.layer1_temperament[k] = v; }, deb),
      onToggleLock: handleToggleLock,
    });
    tempSliders[k] = s;
    l1Card.appendChild(s.el);
  }
  const txtStimulusNotes = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtStimulusNotes.placeholder = '刺激意义与躯体特质注释…';
  txtStimulusNotes.addEventListener('change', () => {
    mutateSelected((d) => { d.layer1_temperament.stimulusNotes = txtStimulusNotes.value.trim(); }, false);
  });
  l1Card.appendChild(txtStimulusNotes);
  detailTabs.traits.body.appendChild(l1Card);

  const l2Card = el('div', 'pa-card');
  l2Card.appendChild(el('div', 'pa-section-title', '第 2 层 · HEXACO 六因素稳定特质'));
  /** @type {Record<string, ReturnType<typeof createPrecisionSlider>>} */
  const hexSliders = {};
  /** @type {Record<string, HTMLInputElement>} */
  const facetInputs = {};
  for (const k of HEXACO_KEYS) {
    const sp = HEXACO_SPECS[k];
    const s = createPrecisionSlider({
      label: sp.label,
      min: 0,
      max: 100,
      color: sp.color,
      hint: `0=${sp.low} ↔ 100=${sp.high}`,
      lockPath: `layer2.${k}`,
      onValue: (v, deb) => mutateSelected((d) => { d.layer2_traits.hexaco[k] = v; }, deb),
      onToggleLock: handleToggleLock,
    });
    hexSliders[k] = s;
    l2Card.appendChild(s.el);
  }
  const btnToggleFacets = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-full', '展开 / 收起 24 细分侧面'));
  btnToggleFacets.type = 'button';
  const facetsWrap = el('div', 'pa-btn-grid pa-hidden');
  bindMobileSafeTap(btnToggleFacets, () => facetsWrap.classList.toggle('pa-hidden'));
  for (const dk of HEXACO_KEYS) {
    for (const f of HEXACO_SPECS[dk].facets) {
      const box = el('div', 'pa-field');
      box.appendChild(el('label', 'pa-label', `${HEXACO_SPECS[dk].label.slice(0, 1)}·${f.label}`));
      const inp = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
      inp.type = 'number';
      inp.min = '0';
      inp.max = '100';
      inp.placeholder = '继承主域';
      inp.addEventListener('change', () => {
        const raw = inp.value.trim();
        mutateSelected((d) => {
          d.layer2_traits.facets[f.key] = raw === '' ? null : round1(clamp(Number(raw), 0, 100, 50));
        }, false);
      });
      box.appendChild(inp);
      facetsWrap.appendChild(box);
      facetInputs[f.key] = inp;
    }
  }
  const txtTraitNotes = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtTraitNotes.placeholder = '特质表达底色（会随每轮消息影响语气与动作）…';
  txtTraitNotes.addEventListener('change', () => {
    mutateSelected((d) => { d.layer2_traits.traitExpressionNotes = txtTraitNotes.value.trim(); }, false);
  });
  l2Card.appendChild(btnToggleFacets);
  l2Card.appendChild(facetsWrap);
  l2Card.appendChild(txtTraitNotes);
  detailTabs.traits.body.appendChild(l2Card);

  // --- 详情页 Tab 3：第 3 层适应机制 ---
  const relCard = el('div', 'pa-card');
  relCard.appendChild(el('div', 'pa-section-title', '成人依恋、IPC 人际环与 Schwartz 价值观'));
  const slAttAnx = createPrecisionSlider({
    label: '依恋焦虑',
    min: 0,
    max: 100,
    color: '#f472b6',
    lockPath: 'attachment.anxiety',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.attachment.anxiety = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slAttAvd = createPrecisionSlider({
    label: '依恋回避',
    min: 0,
    max: 100,
    color: '#60a5fa',
    lockPath: 'attachment.avoidance',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.attachment.avoidance = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slIpcAgency = createPrecisionSlider({
    label: 'IPC 支配–顺从',
    min: -100,
    max: 100,
    color: '#fb923c',
    lockPath: 'ipc.agency',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.ipc.agency = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slIpcComm = createPrecisionSlider({
    label: 'IPC 友善–敌对',
    min: -100,
    max: 100,
    color: '#34d399',
    lockPath: 'ipc.communion',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.ipc.communion = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slSchOpen = createPrecisionSlider({
    label: '价值观：开放变革 ↔ 保守',
    min: -100,
    max: 100,
    color: '#c084fc',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.opennessVsConservation = v; }, deb),
  });
  const slSchTrans = createPrecisionSlider({
    label: '价值观：自我超越 ↔ 自我增强',
    min: -100,
    max: 100,
    color: '#38bdf8',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.transcendenceVsEnhancement = v; }, deb),
  });
  const inpPriorityVals = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpPriorityVals.placeholder = '优先价值观（逗号分隔）';
  inpPriorityVals.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.schwartz.priorityValues = splitList(inpPriorityVals.value); }, false);
  });
  const inpMotiveGap = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpMotiveGap.placeholder = '外显 vs 内隐动机反差…';
  inpMotiveGap.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.implicitMotives.explicitVsImplicitGap = inpMotiveGap.value.trim(); }, false);
  });
  relCard.appendChild(slAttAnx.el);
  relCard.appendChild(slAttAvd.el);
  relCard.appendChild(slIpcAgency.el);
  relCard.appendChild(slIpcComm.el);
  relCard.appendChild(slSchOpen.el);
  relCard.appendChild(slSchTrans.el);
  relCard.appendChild(inpPriorityVals);
  relCard.appendChild(inpMotiveGap);
  detailTabs.adapt.body.appendChild(relCard);

  const copingCard = el('div', 'pa-card');
  copingCard.appendChild(el('div', 'pa-section-title', 'Gross 情绪调节与 Vaillant 四级防御'));
  const selGross = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const gk of GROSS_STAGE_KEYS) {
    const o = document.createElement('option');
    o.value = gk;
    o.textContent = GROSS_STAGES[gk];
    selGross.appendChild(o);
  }
  selGross.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.grossRegulation.preferredStage = selGross.value; }, false);
  });
  const selVaillant = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const vk of VAILLANT_LEVEL_KEYS) {
    const o = document.createElement('option');
    o.value = vk;
    o.textContent = VAILLANT_LEVELS[vk];
    selVaillant.appendChild(o);
  }
  selVaillant.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.vaillantDefenses.primaryLevel = selVaillant.value; }, false);
  });
  const inpVaillantMechs = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpVaillantMechs.placeholder = '常用防御机制（逗号分隔）';
  inpVaillantMechs.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.vaillantDefenses.mechanisms = splitList(inpVaillantMechs.value); }, false);
  });
  copingCard.appendChild(selGross);
  copingCard.appendChild(selVaillant);
  copingCard.appendChild(inpVaillantMechs);
  detailTabs.adapt.body.appendChild(copingCard);

  const capsCard = el('div', 'pa-card');
  capsCard.appendChild(el('div', 'pa-section-title', 'CAPS 条件签名（If…Then…）'));
  const capsListBox = el('div', 'pa-stack');
  const inpCapsIf = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsIf.placeholder = 'If（情境触发）…';
  const inpCapsThen = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsThen.placeholder = 'Then（条件反应）…';
  const btnAddCaps = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '＋ 添加 CAPS 规则'));
  btnAddCaps.type = 'button';
  bindMobileSafeTap(btnAddCaps, () => {
    const ifText = inpCapsIf.value.trim();
    const thenText = inpCapsThen.value.trim();
    if (!ifText || !thenText) return;
    const newId = createId('caps');
    inpCapsIf.value = '';
    inpCapsThen.value = '';
    mutateSelected((d) => {
      d.layer3_adaptations.capsRules.push({
        id: newId,
        ifCueText: ifText,
        cueTags: [],
        thenBehaviorText: thenText,
        weight: 70,
        threshold: 60,
        cooldownTurns: 2,
        lastTriggeredTurn: -10,
        active: false,
      });
    }, false);
  });
  capsCard.appendChild(capsListBox);
  capsCard.appendChild(inpCapsIf);
  capsCard.appendChild(inpCapsThen);
  capsCard.appendChild(btnAddCaps);
  detailTabs.adapt.body.appendChild(capsCard);

  const schemaCard = el('div', 'pa-card');
  schemaCard.appendChild(el('div', 'pa-section-title', 'Beck / Young 核心图式'));
  const schemaListBox = el('div', 'pa-stack');
  const selSchemaType = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const st of YOUNG_SCHEMA_TYPES) {
    const o = document.createElement('option');
    o.value = st;
    o.textContent = st;
    selSchemaType.appendChild(o);
  }
  const inpSchemaBelief = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpSchemaBelief.placeholder = '核心信念原句…';
  const btnAddSchema = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '＋ 添加图式'));
  btnAddSchema.type = 'button';
  bindMobileSafeTap(btnAddSchema, () => {
    const schemaType = selSchemaType.value;
    const beliefText = inpSchemaBelief.value.trim();
    if (!beliefText) return;
    const newId = createId('sch');
    inpSchemaBelief.value = '';
    mutateSelected((d) => {
      d.layer3_adaptations.schemas.push({
        id: newId,
        schemaType,
        coreBeliefText: beliefText,
        cueTags: [],
        activation: 25,
      });
    }, false);
  });
  schemaCard.appendChild(schemaListBox);
  schemaCard.appendChild(selSchemaType);
  schemaCard.appendChild(inpSchemaBelief);
  schemaCard.appendChild(btnAddSchema);
  detailTabs.adapt.body.appendChild(schemaCard);

  // --- 详情页 Tab 4：第 4 层叙事 + 第 5 层生态与 5P + 不可更改性格底色 ---
  const loreRebtn = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '📚 比对世界书完善五层画像')
  );
  loreRebtn.type = 'button';
  const loreStatusBanner = el('div', 'pa-status-banner pa-hidden', '');
  bindMobileSafeTap(loreRebtn, async () => {
    const targetKeyAtStart = selectedCharKey;
    if (!targetKeyAtStart) return;
    loreRebtn.disabled = true;
    const origText = loreRebtn.textContent;
    loreRebtn.textContent = '⏳ 正在双通道调用 AI 比对世界书并填表…';
    loreStatusBanner.className = 'pa-status-banner';
    loreStatusBanner.textContent = '⏳ 正在读取世界书词条并并行解析性格底色、叙事5P、微系统社会网络与心理参数…';
    try {
      const res = await controller.bootstrapCharacter(targetKeyAtStart, true);
      if (res?.profile && selectedCharKey === targetKeyAtStart) {
        draftProfile = normalizeCharacterProfile(res.profile);
        renderDetail();
      }
      const isAiOk = res?.source === 'ai';
      loreStatusBanner.className = `pa-status-banner ${isAiOk ? 'pa-status-ok' : 'pa-status-err'}`;
      loreStatusBanner.textContent = res?.message || '世界书比对完成';
      showToast(res?.message || '世界书比对完成', isAiOk ? 'ok' : 'err');
      await refreshPhone();
    } catch (err) {
      const errMsg = `世界书比对失败：${err instanceof Error ? err.message : String(err)}`;
      loreStatusBanner.className = 'pa-status-banner pa-status-err';
      loreStatusBanner.textContent = errMsg;
      showToast(errMsg, 'err');
    } finally {
      loreRebtn.textContent = origText;
      loreRebtn.disabled = false;
    }
  });
  detailTabs.narr5p.body.appendChild(loreRebtn);
  detailTabs.narr5p.body.appendChild(loreStatusBanner);

  const coreCard = el('div', 'pa-card');
  const coreHead = el('div', 'pa-row-between');
  coreHead.appendChild(el('span', 'pa-section-title', '💎 不可更改的性格底色'));
  const coreLockBadge = el('span', 'pa-badge', '待确认');
  coreHead.appendChild(coreLockBadge);
  const txtImmutableCore = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtImmutableCore.rows = 6;
  txtImmutableCore.placeholder = '全面刻画人物性格底色：表里性格与反差、核心价值观与底线、人际/亲密互动模式、说话风格与习惯动作、压力/冲突时的应激反应（宁全勿漏）…';
  txtImmutableCore.addEventListener('change', () => {
    mutateSelected(
      (d) => {
        d.immutableCore = {
          ...(d.immutableCore || { locked: false, lockedAt: null }),
          summary: txtImmutableCore.value.trim().slice(0, 1200),
        };
      },
      false,
      { refreshProjection: true },
    );
  });
  const btnConfirmCore = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🔒 确定性格底色（确认后 AI 永不再修改）')
  );
  btnConfirmCore.type = 'button';
  bindMobileSafeTap(btnConfirmCore, async () => {
    if (!selectedCharKey) return;
    const text = txtImmutableCore.value.trim();
    if (!text) {
      showToast('请先填写性格底色，再点击确定锁定', 'err');
      return;
    }
    btnConfirmCore.disabled = true;
    try {
      const saved = await controller.confirmImmutableCore(selectedCharKey, text);
      if (saved) {
        draftProfile = normalizeCharacterProfile(saved);
        renderDetail();
      }
      showToast('🔒 已确定性格底色，此后 AI 不会再修改此栏目', 'ok');
    } catch (err) {
      showToast(`锁定失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btnConfirmCore.disabled = false;
    }
  });
  coreCard.appendChild(coreHead);
  coreCard.appendChild(txtImmutableCore);
  coreCard.appendChild(btnConfirmCore);
  coreCard.appendChild(el('div', 'pa-muted', '提示：你可随时手动修改；点击“确定”后，AI 自动演化与世界书重读都将永久跳过此栏目。'));
  detailTabs.narr5p.body.appendChild(coreCard);

  const narrCard = el('div', 'pa-card');
  narrCard.appendChild(el('div', 'pa-section-title', '第 4 层 · McAdams 叙事身份'));
  const selTone = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_TONES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTone.appendChild(o);
  }
  selTone.addEventListener('change', () => mutateSelected((d) => { d.layer4_narrative.sequenceTone = selTone.value; }, false));
  const selTheme = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_THEMES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTheme.appendChild(o);
  }
  selTheme.addEventListener('change', () => mutateSelected((d) => { d.layer4_narrative.themeFocus = selTheme.value; }, false));
  const txtAutoReason = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtAutoReason.placeholder = '自传体推理（过往如何塑造了现在的我）…';
  txtAutoReason.addEventListener('change', () => {
    mutateSelected((d) => { d.layer4_narrative.autobiographicalReasoning = txtAutoReason.value.trim(); }, false);
  });

  const scenesListBox = el('div', 'pa-stack');
  const selSceneType = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, lbl] of [['turning_point', '转折点'], ['high_point', '高峰体验'], ['low_point', '低谷体验']]) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = lbl;
    selSceneType.appendChild(o);
  }
  const inpSceneTitle = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpSceneTitle.placeholder = '核场景标题…';
  const txtSceneBody = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtSceneBody.placeholder = '核场景正文…';
  const btnAddScene = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '＋ 添加核场景'));
  btnAddScene.type = 'button';
  bindMobileSafeTap(btnAddScene, () => {
    if (!inpSceneTitle.value.trim() && !txtSceneBody.value.trim()) return;
    mutateSelected((d) => {
      d.layer4_narrative.nuclearScenes.push({
        id: createId('scn'),
        type: selSceneType.value,
        title: inpSceneTitle.value.trim() || '核场景',
        narrativeText: txtSceneBody.value.trim(),
        triggerKeywords: [],
      });
    }, false);
    inpSceneTitle.value = '';
    txtSceneBody.value = '';
  });
  narrCard.appendChild(selTone);
  narrCard.appendChild(selTheme);
  narrCard.appendChild(txtAutoReason);
  narrCard.appendChild(scenesListBox);
  narrCard.appendChild(selSceneType);
  narrCard.appendChild(inpSceneTitle);
  narrCard.appendChild(txtSceneBody);
  narrCard.appendChild(btnAddScene);
  detailTabs.narr5p.body.appendChild(narrCard);

  const mkTxt = (label, ph, onChg) => {
    const f = el('div', 'pa-field');
    f.appendChild(el('label', 'pa-label', label));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
    inp.placeholder = ph;
    inp.addEventListener('change', () => onChg(inp.value));
    f.appendChild(inp);
    return { f, inp };
  };
  const eco5pCard = el('div', 'pa-card');
  eco5pCard.appendChild(el('div', 'pa-section-title', '第 5 层 · 生态与临床 5P 因果链'));
  const fMicro = mkTxt('微系统（家庭/伴侣/同伴）', '直接互动环境', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.ecology.microsystem = v.trim(); }, false),
  );
  const fMacro = mkTxt('宏系统（文化/社会规范）', '文化背景', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.ecology.macrosystem = v.trim(); }, false),
  );
  const fPresenting = mkTxt('5P · 当前表现', '当下核心模式', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.presenting = v.trim(); }, false),
  );
  const fPredisp = mkTxt('5P · 易感因素（逗号分隔）', '成长史与依恋基础', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.predisposing = splitList(v); }, false),
  );
  const fPrecip = mkTxt('5P · 诱发因素（逗号分隔）', '近期应激触发', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.precipitating = splitList(v); }, false),
  );
  const fPerpet = mkTxt('5P · 维持因素（逗号分隔）', '持续循环机制', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.perpetuating = splitList(v); }, false),
  );
  const fProtect = mkTxt('5P · 保护因素（逗号分隔）', '韧性与支持优势', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.protective = splitList(v); }, false),
  );
  for (const x of [fMicro, fMacro, fPresenting, fPredisp, fPrecip, fPerpet, fProtect]) eco5pCard.appendChild(x.f);
  detailTabs.narr5p.body.appendChild(eco5pCard);

  // --- 第 5 层扩展：微系统社会关系网络（SVG 放射图谱 + 关系列表 + 手动添加）---
  const socialNetCard = el('div', 'pa-card');
  const socialNetHead = el('div', 'pa-row-between');
  socialNetHead.appendChild(el('span', 'pa-section-title', '🕸️ 微系统社会关系网络'));
  const socialNetCountBadge = el('span', 'pa-badge', '0 节点');
  socialNetHead.appendChild(socialNetCountBadge);
  socialNetCard.appendChild(socialNetHead);
  socialNetCard.appendChild(
    el('div', 'pa-muted', '自动从世界书与对话中梳理人物社会网络（绿线=亲密支持、红虚线=高压冲突、紫线=一般关系；点击已入库人物节点可直接跳转）。'),
  );
  const socialGraphBox = el('div', 'pa-social-graph');
  socialNetCard.appendChild(socialGraphBox);
  const socialListBox = el('div', 'pa-stack');
  socialNetCard.appendChild(socialListBox);

  const socialAddWrap = el('div', 'pa-item-card');
  socialAddWrap.appendChild(el('div', 'pa-label', '手动添加关系节点'));
  const inpRelTarget = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelTarget.placeholder = '关联人物姓名（如：林夫人 / 陆梦）';
  const selRelType = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const k of SOCIAL_RELATION_TYPE_KEYS) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = SOCIAL_RELATION_TYPES[k];
    selRelType.appendChild(o);
  }
  const inpRelRole = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelRole.placeholder = '具体关系标签（如：母亲 / 师父 / 闺蜜 / 情敌）';
  const relNumRow = el('div', 'pa-row');
  const inpRelClose = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelClose.type = 'number';
  inpRelClose.min = '0';
  inpRelClose.max = '100';
  inpRelClose.value = '65';
  inpRelClose.placeholder = '亲近 0-100';
  const inpRelTension = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelTension.type = 'number';
  inpRelTension.min = '0';
  inpRelTension.max = '100';
  inpRelTension.value = '25';
  inpRelTension.placeholder = '张力 0-100';
  relNumRow.appendChild(inpRelClose);
  relNumRow.appendChild(inpRelTension);
  const inpRelAtt = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelAtt.placeholder = '对 TA 的态度与相处特点（如：敬重中带着压抑）';
  const btnAddSocial = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary pa-btn-full', '+ 添加关系节点'));
  btnAddSocial.type = 'button';
  bindMobileSafeTap(btnAddSocial, () => {
    const tName = inpRelTarget.value.trim();
    if (!tName) {
      showToast('请输入关联人物姓名', 'err');
      return;
    }
    const rType = selRelType.value || 'other';
    const rRole = inpRelRole.value.trim() || SOCIAL_RELATION_TYPES[rType] || '关联人物';
    const closeness = clamp(Number(inpRelClose.value), 0, 100, 60);
    const tension = clamp(Number(inpRelTension.value), 0, 100, 20);
    const attitude = inpRelAtt.value.trim();
    mutateSelected((d) => {
      const prev = Array.isArray(d.layer5_ecology5p.socialNetwork) ? d.layer5_ecology5p.socialNetwork : [];
      const filtered = prev.filter((x) => x.targetName.toLowerCase() !== tName.toLowerCase());
      filtered.push({
        id: createId('rel'),
        targetName: tName,
        relationType: rType,
        roleLabel: rRole,
        closeness,
        tension,
        powerBalance: 0,
        attitude,
        source: 'manual',
        updatedAt: Date.now(),
      });
      d.layer5_ecology5p.socialNetwork = filtered;
    }, false);
    inpRelTarget.value = '';
    inpRelRole.value = '';
    inpRelAtt.value = '';
    showToast(`已添加关系节点：${tName}`, 'ok');
  });
  for (const x of [inpRelTarget, selRelType, inpRelRole, relNumRow, inpRelAtt, btnAddSocial]) {
    socialAddWrap.appendChild(x);
  }
  socialNetCard.appendChild(socialAddWrap);
  detailTabs.narr5p.body.appendChild(socialNetCard);

  // --- 详情页 Tab 5：LOTS 互证 ---
  const discCard = el('div', 'pa-card');
  discCard.appendChild(el('div', 'pa-section-title', '自他认知偏差（D = S − O）'));
  const discListBox = el('div', 'pa-stack');
  discCard.appendChild(discListBox);
  detailTabs.lots.body.appendChild(discCard);

  const lotsAddCard = el('div', 'pa-card');
  lotsAddCard.appendChild(el('div', 'pa-section-title', 'LOTS 四源证据记录'));
  const selLotsSource = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, lbl] of Object.entries(LOTS_SOURCES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = lbl;
    selLotsSource.appendChild(o);
  }
  const inpLotsConstruct = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsConstruct.placeholder = '构念（如：冷静度 / 依恋依赖）';
  const inpLotsScore = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsScore.type = 'number';
  inpLotsScore.min = '0';
  inpLotsScore.max = '100';
  inpLotsScore.placeholder = '可选量化分 0~100';
  const inpLotsText = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsText.placeholder = '具体原话或可见行为…';
  const btnAddLots = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '＋ 记录证据并重算 S−O'));
  btnAddLots.type = 'button';
  bindMobileSafeTap(btnAddLots, () => {
    if (!inpLotsConstruct.value.trim() && !inpLotsText.value.trim()) return;
    const rawScore = inpLotsScore.value.trim();
    mutateSelected((d) => {
      d.lots.records.push({
        id: createId('lots'),
        source: selLotsSource.value,
        reporter: selLotsSource.value === 'S' ? d.characterName : '观察者',
        construct: inpLotsConstruct.value.trim() || '情绪表现',
        score: rawScore === '' ? null : round1(clamp(Number(rawScore), 0, 100, 50)),
        text: inpLotsText.value.trim(),
        timestamp: Date.now(),
        eventId: '',
      });
    }, false);
    inpLotsConstruct.value = '';
    inpLotsScore.value = '';
    inpLotsText.value = '';
  });
  const lotsListBox = el('div', 'pa-stack');
  lotsAddCard.appendChild(selLotsSource);
  lotsAddCard.appendChild(inpLotsConstruct);
  lotsAddCard.appendChild(inpLotsScore);
  lotsAddCard.appendChild(inpLotsText);
  lotsAddCard.appendChild(btnAddLots);
  lotsAddCard.appendChild(lotsListBox);
  detailTabs.lots.body.appendChild(lotsAddCard);

  const histCard = el('div', 'pa-card');
  const histHead = el('div', 'pa-row-between');
  histHead.appendChild(el('span', 'pa-section-title', '每轮演化日志'));
  const btnEvalNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚡ 立即评估一次'));
  btnEvalNow.type = 'button';
  btnEvalNow.style.minHeight = '28px';
  btnEvalNow.style.fontSize = '11px';
  bindMobileSafeTap(btnEvalNow, async () => {
    btnEvalNow.disabled = true;
    try {
      await controller.runPostTurnEvaluation();
      await refreshPhone();
    } finally {
      btnEvalNow.disabled = false;
    }
  });
  histHead.appendChild(btnEvalNow);
  const histListBox = el('div', 'pa-stack');
  histCard.appendChild(histHead);
  histCard.appendChild(histListBox);
  detailTabs.lots.body.appendChild(histCard);

  // --- 详情页 Tab 6：心声行动（每轮填表与数值修正后自动结合数值输出内心想法与接下来行为表现，可手动修改） ---
  const projCard = el('div', 'pa-card');
  const projHead = el('div', 'pa-row-between');
  projHead.appendChild(el('span', 'pa-section-title', '💭 此时内心想法与接下来行为表现'));
  const projSourceBadge = el('span', 'pa-badge pa-badge-ok', '结合数值推演');
  projHead.appendChild(projSourceBadge);
  const projMetricsLine = el('div', 'pa-muted', '');

  const lblThought = el('div', 'pa-section-title', '💭 此时人物内心想法（可手动修改）');
  const txtInnerThought = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtInnerThought.rows = 3;
  txtInnerThought.placeholder = '每轮填表或微调数值后自动生成，也可直接手动改写…';

  const lblNextBeh = el('div', 'pa-section-title', '🎬 接下来行为表现（可手动修改）');
  const txtNextBehavior = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtNextBehavior.rows = 3;
  txtNextBehavior.placeholder = '结合当前情绪张力与防御机制推演接下来的语气、动作与回应策略…';

  const saveManualProjection = () => {
    mutateSelected(
      (d) => {
        d.liveProjection = {
          innerThought: txtInnerThought.value.trim().slice(0, 320),
          nextBehavior: txtNextBehavior.value.trim().slice(0, 320),
          updatedAt: Date.now(),
          source: 'manual',
          manualOverride: true,
        };
      },
      false,
      { refreshProjection: false },
    );
  };
  txtInnerThought.addEventListener('change', saveManualProjection);
  txtNextBehavior.addEventListener('change', saveManualProjection);

  const projBtns = el('div', 'pa-btn-grid');
  const btnResynthProj = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '🔄 按当前数值重新推演'));
  btnResynthProj.type = 'button';
  const btnApplyProjNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '⚡ 保存并生效到下一句'));
  btnApplyProjNow.type = 'button';
  bindMobileSafeTap(btnResynthProj, async () => {
    if (!selectedCharKey) return;
    btnResynthProj.disabled = true;
    const orig = btnResynthProj.textContent;
    btnResynthProj.textContent = '⏳ 正在结合剧情与数值推演…';
    try {
      const res = await controller.resynthesizeLiveProjection(selectedCharKey);
      if (res?.profile) {
        draftProfile = normalizeCharacterProfile(res.profile);
        txtInnerThought.value = draftProfile.liveProjection?.innerThought || '';
        txtNextBehavior.value = draftProfile.liveProjection?.nextBehavior || '';
        renderDetail();
      }
      showToast(res?.message || '已重新推演内心想法与后续表现', res?.source === 'ai' ? 'ok' : 'ok');
    } catch (err) {
      showToast(`推演失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btnResynthProj.textContent = orig;
      btnResynthProj.disabled = false;
    }
  });
  bindMobileSafeTap(btnApplyProjNow, async () => {
    const targetKeyAtStart = selectedCharKey;
    if (!targetKeyAtStart) return;
    const thoughtVal = txtInnerThought.value.trim().slice(0, 320);
    const behVal = txtNextBehavior.value.trim().slice(0, 320);
    await controller.updateCharacterFromUI(targetKeyAtStart, (d) => {
      d.liveProjection = {
        innerThought: thoughtVal,
        nextBehavior: behVal,
        updatedAt: Date.now(),
        source: 'manual',
        manualOverride: true,
      };
      return d;
    });
    await controller.applyManualInjectionNow(targetKeyAtStart);
    showToast('已保存内心想法与行为表现并写入下一句指令', 'ok');
    await refreshPhone();
  });
  projBtns.appendChild(btnResynthProj);
  projBtns.appendChild(btnApplyProjNow);

  projCard.appendChild(projHead);
  projCard.appendChild(projMetricsLine);
  projCard.appendChild(lblThought);
  projCard.appendChild(txtInnerThought);
  projCard.appendChild(lblNextBeh);
  projCard.appendChild(txtNextBehavior);
  projCard.appendChild(projBtns);
  projCard.appendChild(
    el('div', 'pa-muted', '说明：每轮对话演化或手动调整上方滑块数值后会自动更新；你手动改写后的内容会直接随下一条消息发出并影响回复。'),
  );
  detailTabs.projection.body.appendChild(projCard);

  // --- 长期情感底色（角色卡有则时刻同步，没有则插件自主慢速演化） ---
  const ltCard = el('div', 'pa-card');
  ltCard.appendChild(el('div', 'pa-section-title', '💗 长期情感底色（卡同步 / 自主演化）'));
  /** @type {Record<string, { slider: ReturnType<typeof createPrecisionSlider>, badge: HTMLElement }>} */
  const ltControls = {};
  for (const k of LONG_TERM_AFFECT_KEYS) {
    const sp = LONG_TERM_AFFECT_SPECS[k];
    const badge = el('span', 'pa-badge', '🧠 自主演化');
    const slider = createPrecisionSlider({
      label: sp.label,
      min: sp.min,
      max: sp.max,
      color: sp.color,
      lockPath: `longTermAffect.${k}`,
      onValue: (v, deb) =>
        mutateSelected((d) => {
          d.longTermAffect[k] = v;
          if (k === 'affection') d.rapport.intimacy = v;
          if (k === 'dependence') d.rapport.dependence = v;
        }, deb),
      onToggleLock: handleToggleLock,
    });
    const headRow = slider.el.querySelector('.pa-slider-head');
    if (headRow) headRow.appendChild(badge);
    ltControls[k] = { slider, badge };
    ltCard.appendChild(slider.el);
  }
  const ltExtrasBox = el('div', 'pa-row-between');
  ltCard.appendChild(ltExtrasBox);
  ltCard.appendChild(
    el('div', 'pa-muted', '规则：若酒馆变量或回复状态栏已有某属性，将自动标记「🔗 卡同步」时刻对齐；没有的维度由插件按每轮情景慢速自主演化。'),
  );
  detailTabs.projection.body.appendChild(ltCard);

  // --- 活人感：关系表现、角色称呼谱、生活切片与本轮脉冲观测 ---
  const rapCard = el('div', 'pa-card');
  const rapHead = el('div', 'pa-row-between');
  rapHead.appendChild(el('span', 'pa-section-title', '✨ 活人感与关系表现'));
  const moodTagBadge = el('span', 'pa-badge pa-badge-ok', '气场：平稳');
  rapHead.appendChild(moodTagBadge);
  const impulseTraceLine = el('div', 'pa-muted', '本轮脉冲：尚未触发');
  const sceneCtxLine = el('div', 'pa-muted', '场景识别：等待首轮对话检测');

  const slRapIntimacy = createPrecisionSlider({
    label: '亲密度（对用户）',
    min: 0,
    max: 100,
    color: '#f472b6',
    lockPath: 'rapport.intimacy',
    onValue: (v, deb) => mutateSelected((d) => { d.rapport.intimacy = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slRapPlay = createPrecisionSlider({
    label: '逗弄欲 / 玩心',
    min: 0,
    max: 100,
    color: '#fbbf24',
    lockPath: 'rapport.playfulness',
    onValue: (v, deb) => mutateSelected((d) => { d.rapport.playfulness = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const slRapDep = createPrecisionSlider({
    label: '依赖 / 黏人倾向',
    min: 0,
    max: 100,
    color: '#a78bfa',
    lockPath: 'rapport.dependence',
    onValue: (v, deb) => mutateSelected((d) => { d.rapport.dependence = v; }, deb),
    onToggleLock: handleToggleLock,
  });

  const inpLifeSlice = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLifeSlice.type = 'text';
  inpLifeSlice.placeholder = '今日生活切片（例如：刚在茶楼喝到一杯偏苦的茶…）';
  inpLifeSlice.addEventListener('change', () => {
    mutateSelected(
      (d) => {
        d.rapport.lifeSlice = {
          date: new Date().toISOString().slice(0, 10),
          text: inpLifeSlice.value.trim().slice(0, 180),
        };
      },
      false,
      { refreshProjection: false },
    );
  });

  const addrListBox = el('div', 'pa-stack');
  const inpAddrTerm = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpAddrTerm.type = 'text';
  inpAddrTerm.placeholder = '称呼（如：学长 / 全名）';
  const inpAddrWhen = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpAddrWhen.type = 'text';
  inpAddrWhen.placeholder = '适用场景/语气（如：客气拉扯时）';
  const inpAddrMin = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpAddrMin.type = 'number';
  inpAddrMin.min = '0';
  inpAddrMin.max = '100';
  inpAddrMin.placeholder = '最低亲密度 (0-100)';
  const btnAddAddr = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-full', '＋ 添加角色专属称呼'));
  btnAddAddr.type = 'button';
  bindMobileSafeTap(btnAddAddr, () => {
    const term = inpAddrTerm.value.trim();
    if (!term) return;
    const minInt = Number(inpAddrMin.value);
    mutateSelected(
      (d) => {
        d.rapport.addressLadder.push({
          id: createId('addr'),
          term: term.slice(0, 24),
          when: inpAddrWhen.value.trim().slice(0, 80),
          minIntimacy: Number.isFinite(minInt) ? clamp(minInt, 0, 100, 0) : 0,
          moods: [],
        });
      },
      false,
      { refreshProjection: false },
    );
    inpAddrTerm.value = '';
    inpAddrWhen.value = '';
    inpAddrMin.value = '';
  });

  rapCard.appendChild(rapHead);
  rapCard.appendChild(sceneCtxLine);
  rapCard.appendChild(impulseTraceLine);
  rapCard.appendChild(slRapIntimacy.el);
  rapCard.appendChild(slRapPlay.el);
  rapCard.appendChild(slRapDep.el);
  rapCard.appendChild(el('div', 'pa-section-title', '今日虚拟生活切片'));
  rapCard.appendChild(inpLifeSlice);
  rapCard.appendChild(el('div', 'pa-section-title', '角色对用户称呼谱（按状态自动选用）'));
  rapCard.appendChild(addrListBox);
  rapCard.appendChild(inpAddrTerm);
  rapCard.appendChild(inpAddrWhen);
  rapCard.appendChild(inpAddrMin);
  rapCard.appendChild(btnAddAddr);
  detailTabs.projection.body.appendChild(rapCard);

  const casualCard = el('div', 'pa-card');
  casualCard.appendChild(el('div', 'pa-section-title', '🗂️ 本聊天随口记忆库（十几轮后随机翻旧账）'));
  const casualListBox = el('div', 'pa-stack');
  casualCard.appendChild(casualListBox);
  detailTabs.projection.body.appendChild(casualCard);

  // ==================== 3. 独立「⚙️ 设置与 API」页（世界书索引 + API + 系统开关） ====================
  const worldCard = el('div', 'pa-card');
  worldCard.appendChild(el('div', 'pa-section-title', '📚 世界书索引与检测'));
  const btnInspectWorld = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🔍 索引当前已启用世界书')
  );
  btnInspectWorld.type = 'button';
  const worldStatusBanner = el('div', 'pa-status-banner pa-hidden', '');
  worldCard.appendChild(btnInspectWorld);
  worldCard.appendChild(worldStatusBanner);
  viewSettings.appendChild(worldCard);

  const apiSetCard = el('div', 'pa-card');
  apiSetCard.appendChild(el('div', 'pa-section-title', '🔌 主力 API 设置（支持自动索引模型）'));
  const fBaseUrl = mkTxt('Base URL（末尾含 /v1）', 'https://api.openai.com/v1', () => {});
  const fApiKey = mkTxt('API Key', 'sk-...', () => {});
  fApiKey.inp.type = 'password';
  const btnFetchModels = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🔍 自动索引可用模型名 (/models)')
  );
  btnFetchModels.type = 'button';
  const apiProbeBanner = el('div', 'pa-status-banner pa-hidden', '');
  const selModels = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selModels.appendChild(el('option', '', '-- 点上方按钮自动索引模型 --'));
  const fModelName = mkTxt('模型名称（可点选或手填）', 'gemini-2.5-flash / deepseek-chat', () => {});
  const apiBtns = el('div', 'pa-btn-grid');
  const btnSaveApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '💾 保存 API'));
  btnSaveApi.type = 'button';
  const btnTestApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚡ 测试连通'));
  btnTestApi.type = 'button';
  apiBtns.appendChild(btnSaveApi);
  apiBtns.appendChild(btnTestApi);
  apiSetCard.appendChild(fBaseUrl.f);
  apiSetCard.appendChild(fApiKey.f);
  apiSetCard.appendChild(btnFetchModels);
  apiSetCard.appendChild(apiProbeBanner);
  apiSetCard.appendChild(selModels);
  apiSetCard.appendChild(fModelName.f);
  apiSetCard.appendChild(apiBtns);
  viewSettings.appendChild(apiSetCard);

  const sysCard = el('div', 'pa-card');
  sysCard.appendChild(el('div', 'pa-section-title', '⚙️ 运行与悬浮开关'));
  const mkSwitch = (text) => {
    const lbl = el('label', 'pa-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = mkSwitch('随每轮消息发送五层心理档案，影响模型输出');
  const swAutoEval = mkSwitch('每轮对话后自动演化人物状态与 LOTS 证据');
  const swAutoEnroll = mkSwitch('对话出现新人物时自动读取世界书建档');
  const swShowHud = mkSwitch('在屏幕显示悬浮图标（可拖拽，默认开启）');
  const btnResetOrbInSettings = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-full', '📍 重置悬浮图标位置')
  );
  btnResetOrbInSettings.type = 'button';
  sysCard.appendChild(swEnabled.lbl);
  sysCard.appendChild(swAutoEval.lbl);
  sysCard.appendChild(swAutoEnroll.lbl);
  sysCard.appendChild(swShowHud.lbl);
  sysCard.appendChild(btnResetOrbInSettings);
  viewSettings.appendChild(sysCard);

  const liveSetCard = el('div', 'pa-card');
  liveSetCard.appendChild(el('div', 'pa-section-title', '✨ 活人感引擎设置'));
  const swLiveEnabled = mkSwitch('启用活人感（情绪气场、称呼倾向、随机脉冲、翻旧账）');
  const swIntimacyEnabled = mkSwitch('启用跨世界观亲密行为互动（含逃生舱防出戏约束）');
  const selWorldTag = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [val, txt] of [
    ['auto', '世界观标签：自动识别（默认）'],
    ['xianxia', '世界观标签：仙侠 / 修仙'],
    ['ancient', '世界观标签：古风 / 武侠'],
    ['modern', '世界观标签：现代都市'],
    ['fantasy', '世界观标签：西幻 / 魔法'],
    ['scifi', '世界观标签：科幻 / 星际'],
    ['universal', '世界观标签：仅通用无道具原语'],
  ]) {
    selWorldTag.appendChild(Object.assign(document.createElement('option'), { value: val, textContent: txt }));
  }
  const selExprMode = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selExprMode.appendChild(Object.assign(document.createElement('option'), { value: 'narrative', textContent: '表达模式：叙事 RP（默认，不拆短句不加错字）' }));
  selExprMode.appendChild(Object.assign(document.createElement('option'), { value: 'im', textContent: '表达模式：即时聊天 IM（短句口语化）' }));
  const selTimeSource = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selTimeSource.appendChild(Object.assign(document.createElement('option'), { value: 'off', textContent: '时间感：关闭（默认，尊重剧情自身时间线）' }));
  selTimeSource.appendChild(Object.assign(document.createElement('option'), { value: 'real', textContent: '时间感：跟随现实系统时钟' }));
  const selThoughtMode = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selThoughtMode.appendChild(Object.assign(document.createElement('option'), { value: 'external', textContent: '内心戏：插件后台推演（默认，不额外耗主模型输出）' }));
  selThoughtMode.appendChild(Object.assign(document.createElement('option'), { value: 'model_tag', textContent: '内心戏：主模型输出 <inner_thought> 标签并自动存档' }));

  const fImpulseRate = mkTxt('随机脉冲基础概率 (0~0.35，默认 0.15)', '0.15', () => {});
  fImpulseRate.inp.type = 'number';
  fImpulseRate.inp.step = '0.05';
  fImpulseRate.inp.min = '0';
  fImpulseRate.inp.max = '0.35';
  const fImpulseCooldown = mkTxt('脉冲冷却轮数 (默认 3 轮)', '3', () => {});
  fImpulseCooldown.inp.type = 'number';
  fImpulseCooldown.inp.step = '1';
  fImpulseCooldown.inp.min = '0';
  fImpulseCooldown.inp.max = '10';

  const samplingTip = el(
    'div',
    'pa-muted',
    '推荐主模型采样（请在酒馆预设中自行调节，插件不覆盖）：Temperature 0.85–1.05；若后端支持（如 DeepSeek/本地模型/OpenRouter 部分模型）可开 Min-P 0.05–0.1（注意：Claude 与 OpenAI 官方接口不支持 Min-P）。',
  );
  const btnCompileWorldInSettings = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🌍 编译当前世界观互动库（本聊天只需一次）')
  );
  btnCompileWorldInSettings.type = 'button';
  const worldCompileBanner = el('div', 'pa-status-banner', '当前聊天：内置 72 条跨题材无道具原语（可点上方一键按世界观本土化，全角色共享）');
  bindMobileSafeTap(btnCompileWorldInSettings, async () => {
    btnCompileWorldInSettings.disabled = true;
    const orig = btnCompileWorldInSettings.textContent;
    btnCompileWorldInSettings.textContent = '⏳ 正在分批编译 (1/3)…';
    worldCompileBanner.className = 'pa-status-banner';
    worldCompileBanner.textContent = '正在按世界观分批本土化 36 条代表互动原语（不阻塞聊天，请稍候）…';
    try {
      await saveSettingsFromPhone();
      const res = await controller.compileChatWorldPrimitives({
        onProgress: (done, total, count) => {
          btnCompileWorldInSettings.textContent = `⏳ 编译中 ${Math.min(done + 1, total)}/${total} (已得 ${count} 条)…`;
        },
      });
      worldCompileBanner.className = `pa-status-banner ${res.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      worldCompileBanner.textContent = res.message;
      showToast(res.message, res.ok ? 'ok' : 'err');
      await refreshPhone();
    } catch (err) {
      const msg = `编译失败：${err instanceof Error ? err.message : String(err)}`;
      worldCompileBanner.className = 'pa-status-banner pa-status-err';
      worldCompileBanner.textContent = msg;
      showToast(msg, 'err');
    } finally {
      btnCompileWorldInSettings.textContent = orig;
      btnCompileWorldInSettings.disabled = false;
    }
  });

  liveSetCard.appendChild(swLiveEnabled.lbl);
  liveSetCard.appendChild(swIntimacyEnabled.lbl);
  liveSetCard.appendChild(selWorldTag);
  liveSetCard.appendChild(btnCompileWorldInSettings);
  liveSetCard.appendChild(worldCompileBanner);
  liveSetCard.appendChild(selExprMode);
  liveSetCard.appendChild(selTimeSource);
  liveSetCard.appendChild(selThoughtMode);
  liveSetCard.appendChild(fImpulseRate.f);
  liveSetCard.appendChild(fImpulseCooldown.f);
  liveSetCard.appendChild(samplingTip);
  viewSettings.appendChild(liveSetCard);

  const backupCard = el('div', 'pa-card');
  backupCard.appendChild(el('div', 'pa-section-title', '📦 数据备份与还原'));
  const backupBtns = el('div', 'pa-btn-grid');
  const btnExport = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '导出 JSON'));
  btnExport.type = 'button';
  const btnImport = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '导入 JSON'));
  btnImport.type = 'button';
  const fileInput = /** @type {HTMLInputElement} */ (el('input', 'pa-hidden'));
  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  backupBtns.appendChild(btnExport);
  backupBtns.appendChild(btnImport);
  backupCard.appendChild(backupBtns);
  backupCard.appendChild(fileInput);
  viewSettings.appendChild(backupCard);

  const saveSettingsFromPhone = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swEnabled.chk.checked);
    next.autoEvaluateOnMessage = Boolean(swAutoEval.chk.checked);
    next.autoEnrollOnChat = Boolean(swAutoEnroll.chk.checked);
    next.showFloatingHud = Boolean(swShowHud.chk.checked);
    next.liveliness = {
      ...next.liveliness,
      enabled: Boolean(swLiveEnabled.chk.checked),
      intimacyInteractionEnabled: Boolean(swIntimacyEnabled.chk.checked),
      worldTagOverride: selWorldTag.value || 'auto',
      expressionMode: selExprMode.value === 'im' ? 'im' : 'narrative',
      timeSource: selTimeSource.value === 'real' ? 'real' : 'off',
      innerThoughtMode: selThoughtMode.value === 'model_tag' ? 'model_tag' : 'external',
      impulseBaseRate: clamp(Number(fImpulseRate.inp.value), 0, 0.35, 0.15),
      impulseCooldownTurns: Math.round(clamp(Number(fImpulseCooldown.inp.value), 0, 10, 3)),
    };
    next.api.baseUrl = fBaseUrl.inp.value.trim();
    next.api.apiKey = fApiKey.inp.value.trim();
    next.api.model = fModelName.inp.value.trim();
    await controller.updateSettings(next);
  };
  for (const c of [
    swEnabled.chk,
    swAutoEval.chk,
    swAutoEnroll.chk,
    swShowHud.chk,
    swLiveEnabled.chk,
    swIntimacyEnabled.chk,
    selWorldTag,
    selExprMode,
    selTimeSource,
    selThoughtMode,
    fImpulseRate.inp,
    fImpulseCooldown.inp,
  ]) {
    c.addEventListener('change', () => {
      saveSettingsFromPhone().catch((err) => {
        showToast(`保存设置失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      });
    });
  }
  bindMobileSafeTap(btnResetOrbInSettings, async () => {
    try {
      if (!swShowHud.chk.checked) {
        swShowHud.chk.checked = true;
        await saveSettingsFromPhone();
      }
      resetFloatingOrbPosition();
      showToast('已重置悬浮图标到默认位置', 'ok');
    } catch (err) {
      showToast(`重置失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  });
  bindMobileSafeTap(btnInspectWorld, async () => {
    btnInspectWorld.disabled = true;
    const orig = btnInspectWorld.textContent;
    btnInspectWorld.textContent = '⏳ 正在索引世界书…';
    worldStatusBanner.className = 'pa-status-banner';
    worldStatusBanner.textContent = '正在扫描酒馆全局世界书、当前聊天世界书与内嵌词条…';
    try {
      const report = await controller.inspectWorldInfo();
      const bookSummary = (report.books || [])
        .map((b) => `${b.name}(${b.ok ? `${b.acceptedCount}条` : `失败:${b.error || '未知'}`})`)
        .join('；');
      const ok = report.totalEntries > 0;
      worldStatusBanner.className = `pa-status-banner ${ok ? 'pa-status-ok' : 'pa-status-err'}`;
      worldStatusBanner.textContent = bookSummary ? `${report.status}｜${bookSummary}` : report.status;
      showToast(report.status, ok ? 'ok' : 'err');
    } catch (err) {
      const msg = `世界书索引失败：${err instanceof Error ? err.message : String(err)}`;
      worldStatusBanner.className = 'pa-status-banner pa-status-err';
      worldStatusBanner.textContent = msg;
      showToast(msg, 'err');
    } finally {
      btnInspectWorld.textContent = orig;
      btnInspectWorld.disabled = false;
    }
  });
  bindMobileSafeTap(btnSaveApi, async () => {
    btnSaveApi.disabled = true;
    try {
      await saveSettingsFromPhone();
      apiProbeBanner.className = 'pa-status-banner pa-status-ok';
      apiProbeBanner.textContent = 'API 配置已保存';
      showToast('API 配置已保存', 'ok');
    } catch (err) {
      const msg = `保存失败：${err instanceof Error ? err.message : String(err)}`;
      apiProbeBanner.className = 'pa-status-banner pa-status-err';
      apiProbeBanner.textContent = msg;
      showToast(msg, 'err');
    } finally {
      btnSaveApi.disabled = false;
    }
  });
  bindMobileSafeTap(btnFetchModels, async () => {
    btnFetchModels.disabled = true;
    const orig = btnFetchModels.textContent;
    btnFetchModels.textContent = '⏳ 正在索引模型…';
    apiProbeBanner.className = 'pa-status-banner';
    apiProbeBanner.textContent = '正在请求 /models 索引可用模型…';
    try {
      await saveSettingsFromPhone();
      const r = await controller.indexApiModels();
      apiProbeBanner.className = `pa-status-banner ${r.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      apiProbeBanner.textContent = r.message;
      showToast(r.message, r.ok ? 'ok' : 'err');
      if (r.ok && r.models.length > 0) {
        clear(selModels);
        selModels.appendChild(el('option', '', `-- 共 ${r.models.length} 个模型，点选填入 --`));
        for (const m of r.models) {
          const o = document.createElement('option');
          o.value = m;
          o.textContent = m;
          selModels.appendChild(o);
        }
      }
    } catch (err) {
      const msg = `模型索引失败：${err instanceof Error ? err.message : String(err)}`;
      apiProbeBanner.className = 'pa-status-banner pa-status-err';
      apiProbeBanner.textContent = msg;
      showToast(msg, 'err');
    } finally {
      btnFetchModels.textContent = orig;
      btnFetchModels.disabled = false;
    }
  });
  selModels.addEventListener('change', async () => {
    if (!selModels.value) return;
    fModelName.inp.value = selModels.value;
    await saveSettingsFromPhone();
  });
  bindMobileSafeTap(btnTestApi, async () => {
    btnTestApi.disabled = true;
    const orig = btnTestApi.textContent;
    btnTestApi.textContent = '⏳ 测试中…';
    apiProbeBanner.className = 'pa-status-banner';
    apiProbeBanner.textContent = '正在测试连通性…';
    try {
      await saveSettingsFromPhone();
      const r = await controller.probeApiConnection();
      apiProbeBanner.className = `pa-status-banner ${r.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      apiProbeBanner.textContent = r.message;
      showToast(r.message, r.ok ? 'ok' : 'err');
    } catch (err) {
      const msg = `连通性测试失败：${err instanceof Error ? err.message : String(err)}`;
      apiProbeBanner.className = 'pa-status-banner pa-status-err';
      apiProbeBanner.textContent = msg;
      showToast(msg, 'err');
    } finally {
      btnTestApi.textContent = orig;
      btnTestApi.disabled = false;
    }
  });
  bindMobileSafeTap(btnExport, async () => {
    const json = await controller.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `psycheatlas_backup_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  bindMobileSafeTap(btnImport, () => {
    fileInput.value = '';
    fileInput.click();
  });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const r = await controller.importBackupJson(await f.text());
    apiProbeBanner.className = `pa-status-banner ${r.ok ? 'pa-status-ok' : 'pa-status-err'}`;
    apiProbeBanner.textContent = r.ok ? `成功导入 ${r.count} 个人物档案` : `导入失败：${r.error}`;
  });

  // ==================== 详情渲染与小手机整体刷新 ====================
  const renderDetail = () => {
    if (!draftProfile) return;
    const p = draftProfile;
    navTitleEl.textContent = p.characterName;

    const preview = buildLivePreview(p);
    clear(previewLinesBox);
    for (const line of preview.previewLines) {
      previewLinesBox.appendChild(el('div', 'pa-preview-line', line));
    }
    const snapNow = controller.getRuntimeSnapshot();
    const meta = snapNow?.lastInjectionMeta;
    if (meta && meta.chars > 0) {
      const dt = new Date(meta.injectedAt || Date.now());
      const ts = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`;
      const targetStr = Array.isArray(meta.targets) && meta.targets.length > 0 ? meta.targets.join('、') : p.characterName;
      injectStatusBanner.className = `pa-status-banner ${meta.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      injectStatusBanner.textContent = meta.ok
        ? `✅ 已随输入注入主模型（深度${meta.depth} · ${meta.chars}字 · ${targetStr} · ${ts}）`
        : `⚠️ 提示词已生成（${meta.chars}字），但酒馆 setExtensionPrompt 接口未就绪`;
    } else {
      injectStatusBanner.className = 'pa-status-banner';
      injectStatusBanner.textContent = '⏳ 准备就绪：你发送下一条消息时会自动在生成前注入主模型（深度1）';
    }
    rawPromptPre.textContent = snapNow?.lastInjectedPrompt || preview.promptPreview;

    const locks = p.manualLocks || { characterLocked: false, lockedPaths: [] };
    const lockSet = new Set(locks.lockedPaths || []);
    const allLocked = locks.characterLocked === true;
    chkCharLock.checked = allLocked;

    for (const k of LIVE_STATE_KEYS) liveSliders[k].sync(p.layer3_adaptations.state[k], allLocked || lockSet.has(`state.${k}`));
    for (const k of SDT_KEYS) sdtSliders[k].sync(p.layer3_adaptations.state.sdt[k], allLocked || lockSet.has(`state.sdt.${k}`));
    sliderFriction.sync(p.layer5_ecology5p.sceneFriction, allLocked || lockSet.has('layer5.sceneFriction'));
    sliderSupport.sync(p.layer5_ecology5p.availableSupport, allLocked || lockSet.has('layer5.availableSupport'));

    for (const k of TEMPERAMENT_KEYS) tempSliders[k].sync(p.layer1_temperament[k], allLocked || lockSet.has(`layer1.${k}`));
    if (document.activeElement !== txtStimulusNotes) txtStimulusNotes.value = p.layer1_temperament.stimulusNotes || '';

    for (const k of HEXACO_KEYS) hexSliders[k].sync(p.layer2_traits.hexaco[k], allLocked || lockSet.has(`layer2.${k}`));
    for (const [fk, inp] of Object.entries(facetInputs)) {
      if (document.activeElement !== inp) {
        const fv = p.layer2_traits.facets[fk];
        inp.value = fv === null || fv === undefined ? '' : fmtScore(fv);
      }
    }
    if (document.activeElement !== txtTraitNotes) txtTraitNotes.value = p.layer2_traits.traitExpressionNotes || '';

    slAttAnx.sync(p.layer3_adaptations.attachment.anxiety, allLocked || lockSet.has('attachment.anxiety'));
    slAttAvd.sync(p.layer3_adaptations.attachment.avoidance, allLocked || lockSet.has('attachment.avoidance'));
    slIpcAgency.sync(p.layer3_adaptations.ipc.agency, allLocked || lockSet.has('ipc.agency'));
    slIpcComm.sync(p.layer3_adaptations.ipc.communion, allLocked || lockSet.has('ipc.communion'));
    slSchOpen.sync(p.layer3_adaptations.schwartz.opennessVsConservation, false);
    slSchTrans.sync(p.layer3_adaptations.schwartz.transcendenceVsEnhancement, false);
    if (document.activeElement !== inpPriorityVals) inpPriorityVals.value = (p.layer3_adaptations.schwartz.priorityValues || []).join(', ');
    if (document.activeElement !== inpMotiveGap) inpMotiveGap.value = p.layer3_adaptations.implicitMotives.explicitVsImplicitGap || '';
    selGross.value = p.layer3_adaptations.grossRegulation.preferredStage;
    selVaillant.value = p.layer3_adaptations.vaillantDefenses.primaryLevel;
    if (document.activeElement !== inpVaillantMechs) inpVaillantMechs.value = (p.layer3_adaptations.vaillantDefenses.mechanisms || []).join(', ');

    clear(capsListBox);
    if (p.layer3_adaptations.capsRules.length === 0) {
      capsListBox.appendChild(el('div', 'pa-muted', '暂无 CAPS 条件规则'));
    } else {
      for (const r of p.layer3_adaptations.capsRules) {
        const item = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        top.appendChild(el('span', 'pa-badge', `If: ${r.ifCueText}`));
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '24px';
        del.style.padding = '1px 7px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () => mutateSelected((d) => {
          d.layer3_adaptations.capsRules = d.layer3_adaptations.capsRules.filter((x) => x.id !== r.id);
        }, false));
        top.appendChild(del);
        item.appendChild(top);
        item.appendChild(el('div', 'pa-muted', `Then: ${r.thenBehaviorText}`));
        capsListBox.appendChild(item);
      }
    }

    clear(schemaListBox);
    if (p.layer3_adaptations.schemas.length === 0) {
      schemaListBox.appendChild(el('div', 'pa-muted', '暂无图式记录'));
    } else {
      for (const s of p.layer3_adaptations.schemas) {
        const item = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        top.appendChild(el('span', 'pa-badge pa-badge-warn', `${s.schemaType} · ${fmtScore(s.activation)}`));
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '24px';
        del.style.padding = '1px 7px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () => mutateSelected((d) => {
          d.layer3_adaptations.schemas = d.layer3_adaptations.schemas.filter((x) => x.id !== s.id);
        }, false));
        top.appendChild(del);
        item.appendChild(top);
        item.appendChild(el('div', 'pa-muted', s.coreBeliefText));
        schemaListBox.appendChild(item);
      }
    }

    const ic = p.immutableCore || { summary: '', locked: false };
    if (document.activeElement !== txtImmutableCore) txtImmutableCore.value = ic.summary || '';
    coreLockBadge.className = `pa-badge ${ic.locked ? 'pa-badge-warn' : ''}`;
    coreLockBadge.textContent = ic.locked ? '🔒 已确定 · AI 不可改' : '🔓 待确认';
    btnConfirmCore.textContent = ic.locked
      ? '💾 保存手动修改（AI 仍不可修改此栏）'
      : '🔒 确定性格底色（确认后 AI 永不再修改）';

    const stNow = p.layer3_adaptations.state;
    const proj = p.liveProjection || {};
    const synthFallback = synthesizeLiveProjection(p);
    projMetricsLine.textContent = `当前数值：效价 ${fmtScore(stNow.valence)} · 唤醒 ${fmtScore(stNow.arousal)} · 精力 ${fmtScore(stNow.energy)} · 张力 ${fmtScore(stNow.tension)} ｜ ${synthFallback.summaryBadge}`;
    projSourceBadge.className = `pa-badge ${proj.source === 'manual' ? 'pa-badge-warn' : 'pa-badge-ok'}`;
    projSourceBadge.textContent =
      proj.source === 'manual' ? '已手动改写' : proj.source === 'ai' ? 'AI 结合数值生成' : '数值实时推演';
    if (document.activeElement !== txtInnerThought) {
      txtInnerThought.value = proj.innerThought || synthFallback.innerThought;
    }
    if (document.activeElement !== txtNextBehavior) {
      txtNextBehavior.value = proj.nextBehavior || synthFallback.nextBehavior;
    }

    const moodInfo = deriveMoodTag(p);
    const addrInfo = selectAddressTerm(p, moodInfo);
    moodTagBadge.textContent = addrInfo.term ? `气场：${moodInfo.label} · 倾向「${addrInfo.term}」` : `气场：${moodInfo.label}`;
    const trace = controller.getRuntimeSnapshot().lastLivelinessTrace;
    if (trace?.sceneContext) {
      const sc = trace.sceneContext;
      sceneCtxLine.textContent = `当前场景门控：${sc.worldLabel} · ${sc.presenceLabel} · 紧张度 Lv.${sc.tensionLevel}`;
    } else {
      sceneCtxLine.textContent = '当前场景门控：等待对话自动检测（世界观 / 在场 / 紧张度）';
    }
    impulseTraceLine.textContent =
      trace && trace.impulseTriggered
        ? `最近脉冲（第 ${trace.turnIndex} 轮 · ${trace.characterName}）：[${trace.impulseLabel}]`
        : '最近脉冲：本轮未触发（处于自然对话节奏或冷却中）';

    const lt = p.longTermAffect || {};
    for (const k of LONG_TERM_AFFECT_KEYS) {
      const ctrl = ltControls[k];
      if (!ctrl) continue;
      ctrl.slider.sync(lt[k] ?? LONG_TERM_AFFECT_SPECS[k].defaultVal, allLocked || lockSet.has(`longTermAffect.${k}`));
      const meta = lt.syncMeta?.[k];
      if (meta?.mode === 'synced') {
        ctrl.badge.className = 'pa-badge pa-badge-ok';
        ctrl.badge.textContent = meta.sourceKey ? `🔗 同步:${meta.sourceKey}` : '🔗 卡同步';
      } else {
        ctrl.badge.className = 'pa-badge';
        ctrl.badge.textContent = '🧠 自主演化';
      }
    }
    clear(ltExtrasBox);
    const extras = Array.isArray(lt.syncedExtras) ? lt.syncedExtras : [];
    if (extras.length > 0) {
      for (const ex of extras) {
        ltExtrasBox.appendChild(el('span', 'pa-badge pa-badge-ok', `🔗 ${ex.key}: ${fmtScore(ex.value)}`));
      }
    }

    const rap = p.rapport || { intimacy: 20, playfulness: 40, dependence: 20, addressLadder: [], lifeSlice: { text: '' } };
    slRapIntimacy.sync(rap.intimacy, allLocked || lockSet.has('rapport.intimacy'));
    slRapPlay.sync(rap.playfulness, allLocked || lockSet.has('rapport.playfulness'));
    slRapDep.sync(rap.dependence, allLocked || lockSet.has('rapport.dependence'));
    if (document.activeElement !== inpLifeSlice) inpLifeSlice.value = rap.lifeSlice?.text || '';

    clear(addrListBox);
    if (!Array.isArray(rap.addressLadder) || rap.addressLadder.length === 0) {
      addrListBox.appendChild(el('div', 'pa-muted', '暂无称呼谱（世界书建档自动提取，或手动添加）'));
    } else {
      for (const a of rap.addressLadder) {
        const item = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        top.appendChild(el('span', 'pa-badge', `「${a.term}」· 亲密≥${Math.round(a.minIntimacy)}`));
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '24px';
        del.style.padding = '1px 7px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () =>
          mutateSelected(
            (d) => {
              d.rapport.addressLadder = d.rapport.addressLadder.filter((x) => x.id !== a.id);
            },
            false,
            { refreshProjection: false },
          ),
        );
        top.appendChild(del);
        item.appendChild(top);
        if (a.when) item.appendChild(el('div', 'pa-muted', a.when));
        addrListBox.appendChild(item);
      }
    }

    controller.getChatLiveliness().then((chatLive) => {
      clear(casualListBox);
      const mems = chatLive?.casualMemories || [];
      if (mems.length === 0) {
        casualListBox.appendChild(el('div', 'pa-muted', '暂无随口记忆（聊天中随口提到的喜好/计划会自动收集）'));
      } else {
        for (const m of mems.slice().reverse().slice(0, 10)) {
          const item = el('div', 'pa-item-card');
          const top = el('div', 'pa-row-between');
          top.appendChild(el('span', 'pa-muted', `已提 ${m.recalledCount || 0} 次`));
          const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
          del.type = 'button';
          del.style.minHeight = '24px';
          del.style.padding = '1px 7px';
          del.style.fontSize = '11px';
          bindMobileSafeTap(del, async () => {
            await controller.deleteCasualMemory(m.id);
            renderDetail();
          });
          top.appendChild(del);
          item.appendChild(top);
          item.appendChild(el('div', '', m.text));
          casualListBox.appendChild(item);
        }
      }
    }).catch(() => {});

    selTone.value = p.layer4_narrative.sequenceTone;
    selTheme.value = p.layer4_narrative.themeFocus;
    if (document.activeElement !== txtAutoReason) txtAutoReason.value = p.layer4_narrative.autobiographicalReasoning || '';

    clear(scenesListBox);
    if (p.layer4_narrative.nuclearScenes.length === 0) {
      scenesListBox.appendChild(el('div', 'pa-muted', '暂无核场景'));
    } else {
      for (const sc of p.layer4_narrative.nuclearScenes) {
        const item = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        const typeLabel = sc.type === 'high_point' ? '高峰' : sc.type === 'low_point' ? '低谷' : '转折点';
        top.appendChild(el('span', 'pa-badge', `[${typeLabel}] ${sc.title}`));
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '24px';
        del.style.padding = '1px 7px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () => mutateSelected((d) => {
          d.layer4_narrative.nuclearScenes = d.layer4_narrative.nuclearScenes.filter((x) => x.id !== sc.id);
        }, false));
        top.appendChild(del);
        item.appendChild(top);
        item.appendChild(el('div', 'pa-muted', sc.narrativeText));
        scenesListBox.appendChild(item);
      }
    }

    if (document.activeElement !== fMicro.inp) fMicro.inp.value = p.layer5_ecology5p.ecology.microsystem || '';
    if (document.activeElement !== fMacro.inp) fMacro.inp.value = p.layer5_ecology5p.ecology.macrosystem || '';
    if (document.activeElement !== fPresenting.inp) fPresenting.inp.value = p.layer5_ecology5p.fiveP.presenting || '';
    if (document.activeElement !== fPredisp.inp) fPredisp.inp.value = (p.layer5_ecology5p.fiveP.predisposing || []).join(', ');
    if (document.activeElement !== fPrecip.inp) fPrecip.inp.value = (p.layer5_ecology5p.fiveP.precipitating || []).join(', ');
    if (document.activeElement !== fPerpet.inp) fPerpet.inp.value = (p.layer5_ecology5p.fiveP.perpetuating || []).join(', ');
    if (document.activeElement !== fProtect.inp) fProtect.inp.value = (p.layer5_ecology5p.fiveP.protective || []).join(', ');

    // 渲染微系统社会关系网络（SVG 放射图谱 + 交互卡片列表）
    const socialList = Array.isArray(p.layer5_ecology5p?.socialNetwork) ? p.layer5_ecology5p.socialNetwork : [];
    socialNetCountBadge.textContent = `${socialList.length} 节点`;
    clear(socialGraphBox);
    clear(socialListBox);

    if (socialList.length === 0) {
      socialGraphBox.appendChild(el('div', 'pa-muted', '暂无结构化社会网络节点。点击上方「对比世界书重新完善」或手动添加关系即可生成关系图谱。'));
    } else {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 320 220');
      svg.setAttribute('class', 'pa-social-svg');
      const cx = 160;
      const cy = 110;
      const shown = socialList.slice(0, 10);
      const radiusX = 112;
      const radiusY = 76;

      shown.forEach((rel, idx) => {
        const angle = (Math.PI * 2 * idx) / shown.length - Math.PI / 2;
        const nx = cx + Math.cos(angle) * radiusX;
        const ny = cy + Math.sin(angle) * radiusY;

        const isTense = rel.tension >= 60;
        const isWarm = !isTense && rel.closeness >= 70;
        const stroke = isTense
          ? '#f43f5e'
          : rel.relationType === 'romantic'
            ? '#f472b6'
            : isWarm
              ? '#34d399'
              : '#818cf8';
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('x1', String(cx));
        line.setAttribute('y1', String(cy));
        line.setAttribute('x2', String(Math.round(nx)));
        line.setAttribute('y2', String(Math.round(ny)));
        line.setAttribute('stroke', stroke);
        line.setAttribute('stroke-width', String(Math.max(1.4, (rel.closeness / 100) * 3.4)));
        line.setAttribute('stroke-opacity', '0.82');
        if (isTense) line.setAttribute('stroke-dasharray', '4 3');
        svg.appendChild(line);

        // 边标签（身份关系）
        const mx = (cx + nx) / 2;
        const my = (cy + ny) / 2;
        if (rel.roleLabel) {
          const edgeLbl = document.createElementNS(SVG_NS, 'text');
          edgeLbl.setAttribute('x', String(Math.round(mx)));
          edgeLbl.setAttribute('y', String(Math.round(my - 3)));
          edgeLbl.setAttribute('text-anchor', 'middle');
          edgeLbl.setAttribute('font-size', '9');
          edgeLbl.setAttribute('fill', '#cbd5e1');
          edgeLbl.textContent = rel.roleLabel.slice(0, 6);
          svg.appendChild(edgeLbl);
        }

        // 查找该关联人物是否已在当前聊天建档
        const linkedProf = cachedChars.find(
          (cand) => cand.characterName.toLowerCase() === rel.targetName.toLowerCase(),
        );

        const g = document.createElementNS(SVG_NS, 'g');
        if (linkedProf) {
          g.style.cursor = 'pointer';
          g.addEventListener('click', () => {
            openDetailByKey(linkedProf.characterKey);
          });
        }
        const circle = document.createElementNS(SVG_NS, 'circle');
        circle.setAttribute('cx', String(Math.round(nx)));
        circle.setAttribute('cy', String(Math.round(ny)));
        circle.setAttribute('r', linkedProf ? '18' : '15');
        circle.setAttribute('fill', linkedProf ? 'rgba(99, 102, 241, 0.35)' : 'rgba(30, 41, 59, 0.92)');
        circle.setAttribute('stroke', stroke);
        circle.setAttribute('stroke-width', linkedProf ? '2' : '1.4');
        g.appendChild(circle);

        const lbl = document.createElementNS(SVG_NS, 'text');
        lbl.setAttribute('x', String(Math.round(nx)));
        lbl.setAttribute('y', String(Math.round(ny + 3)));
        lbl.setAttribute('text-anchor', 'middle');
        lbl.setAttribute('font-size', '9.5');
        lbl.setAttribute('font-weight', '600');
        lbl.setAttribute('fill', '#f8fafc');
        lbl.textContent = rel.targetName.slice(0, 4);
        g.appendChild(lbl);
        svg.appendChild(g);
      });

      // 中心本人节点
      const centerCircle = document.createElementNS(SVG_NS, 'circle');
      centerCircle.setAttribute('cx', String(cx));
      centerCircle.setAttribute('cy', String(cy));
      centerCircle.setAttribute('r', '23');
      centerCircle.setAttribute('fill', '#4f46e5');
      centerCircle.setAttribute('stroke', '#e0e7ff');
      centerCircle.setAttribute('stroke-width', '2');
      svg.appendChild(centerCircle);

      const centerLbl = document.createElementNS(SVG_NS, 'text');
      centerLbl.setAttribute('x', String(cx));
      centerLbl.setAttribute('y', String(cy + 4));
      centerLbl.setAttribute('text-anchor', 'middle');
      centerLbl.setAttribute('font-size', '11');
      centerLbl.setAttribute('font-weight', '700');
      centerLbl.setAttribute('fill', '#ffffff');
      centerLbl.textContent = (p.characterName || '本人').slice(0, 4);
      svg.appendChild(centerLbl);

      socialGraphBox.appendChild(svg);

      // 渲染关系详情卡片列表
      for (const rel of socialList) {
        const card = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        const left = el('div', 'pa-row');
        const titleTxt = rel.roleLabel ? `${rel.targetName} · ${rel.roleLabel}` : rel.targetName;
        left.appendChild(el('strong', '', titleTxt));
        left.appendChild(el('span', 'pa-badge', SOCIAL_RELATION_TYPES[rel.relationType] || '其他'));
        top.appendChild(left);

        const right = el('div', 'pa-row');
        const linkedProf = cachedChars.find(
          (cand) => cand.characterName.toLowerCase() === rel.targetName.toLowerCase(),
        );
        if (linkedProf) {
          const btnJump = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '查看 →'));
          btnJump.type = 'button';
          btnJump.style.minHeight = '26px';
          btnJump.style.padding = '2px 8px';
          btnJump.style.fontSize = '11px';
          bindMobileSafeTap(btnJump, () => openDetailByKey(linkedProf.characterKey));
          right.appendChild(btnJump);
        }
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '26px';
        del.style.padding = '2px 8px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () =>
          mutateSelected((d) => {
            d.layer5_ecology5p.socialNetwork = (d.layer5_ecology5p.socialNetwork || []).filter(
              (x) => x.targetName.toLowerCase() !== rel.targetName.toLowerCase(),
            );
          }, false),
        );
        right.appendChild(del);
        top.appendChild(right);
        card.appendChild(top);

        const pwrText =
          rel.powerBalance <= -35
            ? '对方强势'
            : rel.powerBalance >= 35
              ? '我方主导'
              : '权力均衡';
        card.appendChild(
          el(
            'div',
            'pa-muted',
            `亲近 ${Math.round(rel.closeness)} · 张力 ${Math.round(rel.tension)} · ${pwrText}`,
          ),
        );
        if (rel.attitude) {
          card.appendChild(el('div', 'pa-muted', `态度：${rel.attitude}`));
        }
        socialListBox.appendChild(card);
      }
    }

    clear(discListBox);
    const discs = p.lots.discrepancies || [];
    if (discs.length === 0) {
      discListBox.appendChild(el('div', 'pa-muted', '暂无配对的 S 与 O 偏差'));
    } else {
      for (const d of discs) {
        const item = el('div', 'pa-item-card');
        const deltaStr = d.deltaSO === null ? 'null' : `${d.deltaSO > 0 ? '+' : ''}${fmtScore(d.deltaSO)}`;
        const isBig = d.deltaSO !== null && Math.abs(d.deltaSO) >= 20;
        item.appendChild(el('span', `pa-badge ${isBig ? 'pa-badge-alert' : 'pa-badge-ok'}`, `${d.construct} · S−O = ${deltaStr}`));
        if (d.maskNote) item.appendChild(el('div', 'pa-muted', d.maskNote));
        discListBox.appendChild(item);
      }
    }

    clear(lotsListBox);
    const recs = (p.lots.records || []).slice().reverse();
    if (recs.length === 0) {
      lotsListBox.appendChild(el('div', 'pa-muted', '暂无 LOTS 证据'));
    } else {
      for (const r of recs.slice(0, 12)) {
        const item = el('div', 'pa-item-card');
        item.appendChild(el('div', 'pa-muted', `[${r.source}] ${r.construct}${r.score !== null ? ` (${fmtScore(r.score)})` : ''}`));
        if (r.text) item.appendChild(el('div', '', r.text));
        lotsListBox.appendChild(item);
      }
    }

    clear(histListBox);
    const hist = (p.history || []).slice().reverse();
    if (hist.length === 0) {
      histListBox.appendChild(el('div', 'pa-muted', '暂无演化记录'));
    } else {
      for (const h of hist.slice(0, 10)) {
        const item = el('div', 'pa-item-card');
        item.appendChild(el('div', 'pa-muted', `[${h.source}] ${h.summary || '状态演化'}`));
        histListBox.appendChild(item);
      }
    }
  };

  const ensureWandEntry = () => {
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !menu.querySelector('.pa-wand-entry')) {
      const item = el('div', 'list-group-item flex-container flexGap5 pa-wand-entry');
      item.style.cursor = 'pointer';
      item.style.touchAction = 'manipulation';
      item.appendChild(el('span', '', '📱'));
      item.appendChild(el('span', '', 'PsycheAtlas 心象小手机'));
      bindMobileSafeTap(item, () => {
        if (typeof externalOpenPhoneFn === 'function') externalOpenPhoneFn();
      });
      menu.appendChild(item);
    }
  };
  ensureWandEntry();

  const refreshPhone = async () => {
    ensureWandEntry();
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);

    applyOrbState(settings.showFloatingHud !== false);
    fabOrb.classList.toggle('pa-active', isOpen);

    const allChars = await controller.getAllCharacters();
    cachedChars = Array.isArray(allChars) ? allChars : [];
    if (allChars.length > 0) {
      fabBadge.textContent = String(allChars.length);
      fabBadge.classList.remove('pa-hidden');
    } else {
      fabBadge.classList.add('pa-hidden');
    }

    clockEl.textContent = formatClockNow();
    pillDot.classList.toggle('pa-phone-dot-off', settings.enabled === false);
    pillLabel.textContent = settings.enabled !== false ? '心象已激活' : '已暂停';

    const chatLabel = snap.chatIdentity?.hasActiveChat
      ? `💬 当前聊天已自动隔离（${allChars.length}人）`
      : '💬 等待进入聊天会话';
    chatScopePill.textContent = chatLabel;

    if (!isOpen) return;

    swEnabled.chk.checked = settings.enabled !== false;
    swAutoEval.chk.checked = settings.autoEvaluateOnMessage !== false;
    swAutoEnroll.chk.checked = settings.autoEnrollOnChat !== false;
    swShowHud.chk.checked = settings.showFloatingHud !== false;
    swLiveEnabled.chk.checked = settings.liveliness?.enabled !== false;
    swIntimacyEnabled.chk.checked = settings.liveliness?.intimacyInteractionEnabled !== false;
    selWorldTag.value = settings.liveliness?.worldTagOverride || 'auto';
    selExprMode.value = settings.liveliness?.expressionMode === 'im' ? 'im' : 'narrative';
    controller.getChatLiveliness().then((cl) => {
      const cnt = Array.isArray(cl?.worldPrimitives) ? cl.worldPrimitives.length : 0;
      if (cnt > 0 && !btnCompileWorldInSettings.disabled) {
        worldCompileBanner.className = 'pa-status-banner pa-status-ok';
        worldCompileBanner.textContent = `当前聊天已编译 ${cnt} 条世界观专属变体（${cl.worldPrimitivesMeta?.worldTag || 'universal'}），全角色共享 + 72 条通用原语兜底`;
      }
    }).catch(() => {});
    selTimeSource.value = settings.liveliness?.timeSource === 'real' ? 'real' : 'off';
    selThoughtMode.value = settings.liveliness?.innerThoughtMode === 'model_tag' ? 'model_tag' : 'external';
    if (document.activeElement !== fImpulseRate.inp) fImpulseRate.inp.value = String(settings.liveliness?.impulseBaseRate ?? 0.15);
    if (document.activeElement !== fImpulseCooldown.inp) fImpulseCooldown.inp.value = String(settings.liveliness?.impulseCooldownTurns ?? 3);
    if (document.activeElement !== fBaseUrl.inp) fBaseUrl.inp.value = settings.api.baseUrl || '';
    if (document.activeElement !== fApiKey.inp) fApiKey.inp.value = settings.api.apiKey || '';
    if (document.activeElement !== fModelName.inp) fModelName.inp.value = settings.api.model || '';

    if (allChars.length === 0) {
      emptyPhoneBox.classList.remove('pa-hidden');
      rosterListBox.classList.add('pa-hidden');
      clear(rosterListBox);
      if (currentView === 'detail') {
        selectedCharKey = null;
        draftProfile = null;
        setView('home');
      }
      return;
    }

    emptyPhoneBox.classList.add('pa-hidden');
    rosterListBox.classList.remove('pa-hidden');

    clear(rosterListBox);
    for (const c of allChars) {
      const isCur = snap.activeCharacterKey === c.characterKey;
      const tile = el('div', 'pa-char-tile');
      const avatarChar = (c.characterName || '人').slice(0, 1);
      tile.appendChild(el('div', 'pa-char-avatar', avatarChar));

      const info = el('div', 'pa-char-info');
      const nameRow = el('div', 'pa-char-name', c.characterName);
      if (isCur) nameRow.appendChild(el('span', 'pa-badge pa-badge-ok', '活跃'));
      if (c.manualLocks?.characterLocked) nameRow.appendChild(el('span', 'pa-badge pa-badge-warn', '🔒'));
      info.appendChild(nameRow);
      info.appendChild(
        el(
          'div',
          'pa-muted',
          `H${Math.round(c.layer2_traits.hexaco.honestyHumility)} E${Math.round(c.layer2_traits.hexaco.emotionality)} X${Math.round(c.layer2_traits.hexaco.extraversion)} · 张力 ${fmtScore(c.layer3_adaptations.state.tension)}`,
        ),
      );
      tile.appendChild(info);
      tile.appendChild(el('span', 'pa-char-arrow', '›'));

      bindMobileSafeTap(tile, () => {
        selectedCharKey = c.characterKey;
        draftProfile = normalizeCharacterProfile(c);
        setView('detail');
        renderDetail();
      });
      rosterListBox.appendChild(tile);
    }

    if (currentView === 'detail') {
      const found = allChars.find((c) => c.characterKey === selectedCharKey);
      if (!found) {
        selectedCharKey = null;
        draftProfile = null;
        setView('home');
      } else {
        draftProfile = normalizeCharacterProfile(found);
        renderDetail();
      }
    }
  };

  // ==================== 参照 st-yuzi-phone 的悬浮图标 Pointer Events 拖拽/点击 ====================
  const togglePhoneOpen = () => {
    if (isOpen) {
      isOpen = false;
      setModalOpen(false);
      fabOrb.classList.remove('pa-active');
    } else {
      openToHome();
    }
  };

  let orbPointerId = null;
  let orbHasMoved = false;
  let orbStartX = 0;
  let orbStartY = 0;
  let orbOffsetX = 0;
  let orbOffsetY = 0;
  let orbStartTime = 0;
  let orbSuppressNextClick = false;

  const resetOrbGesture = (e) => {
    if (orbPointerId !== null && e && typeof e.pointerId === 'number') {
      try {
        fabOrb.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    fabOrb.classList.remove('pa-dragging');
    orbPointerId = null;
    orbHasMoved = false;
  };

  fabOrb.addEventListener('contextmenu', (e) => e.preventDefault());
  fabOrb.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    orbStartTime = Date.now();
    orbHasMoved = false;
    orbPointerId = e.pointerId;
    const rect = fabOrb.getBoundingClientRect();
    orbOffsetX = e.clientX - rect.left;
    orbOffsetY = e.clientY - rect.top;
    orbStartX = e.clientX;
    orbStartY = e.clientY;
    try {
      fabOrb.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    fabOrb.classList.add('pa-dragging');
  });

  fabOrb.addEventListener('pointermove', (e) => {
    if (e.pointerId !== orbPointerId) return;
    if (Math.hypot(e.clientX - orbStartX, e.clientY - orbStartY) > ORB_DRAG_THRESHOLD) {
      orbHasMoved = true;
    }
    if (!orbHasMoved) return;
    orbPos = constrainOrbPos(e.clientX - orbOffsetX, e.clientY - orbOffsetY);
    fabOrb.style.left = `${orbPos.left}px`;
    fabOrb.style.top = `${orbPos.top}px`;
  });

  fabOrb.addEventListener('pointerup', (e) => {
    if (e.pointerId !== orbPointerId) return;
    const moved = orbHasMoved;
    const elapsed = Date.now() - orbStartTime;
    resetOrbGesture(e);
    orbSuppressNextClick = true;
    setTimeout(() => {
      orbSuppressNextClick = false;
    }, 350);

    if (moved) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(ORB_POS_STORAGE_KEY, JSON.stringify(orbPos));
        }
      } catch {
        // ignore
      }
    } else if (elapsed < 320) {
      togglePhoneOpen();
    }
  });

  fabOrb.addEventListener('pointercancel', resetOrbGesture);
  fabOrb.addEventListener('lostpointercapture', resetOrbGesture);
  fabOrb.addEventListener('click', () => {
    // 兼容键盘回车或非 PointerEvent 环境的点击触发，避免与 pointerup 重复触发
    if (orbSuppressNextClick) return;
    togglePhoneOpen();
  });

  // ==================== 小手机导航与交互事件 ====================
  const openToHome = async () => {
    isOpen = true;
    selectedCharKey = null;
    draftProfile = null;
    addFormCard.classList.add('pa-hidden');
    setView('home');
    setModalOpen(true);
    await controller.syncCurrentChat();
    await refreshPhone();
  };

  externalOpenPhoneFn = openToHome;
  if (typeof globalThis !== 'undefined') {
    globalThis.__PSYCHE_ATLAS_OPEN_PHONE__ = openToHome;
  }

  bindMobileSafeTap(btnClosePhone, () => {
    isOpen = false;
    setModalOpen(false);
    fabOrb.classList.remove('pa-active');
  });
  bindMobileSafeTap(btnNavBack, () => {
    selectedCharKey = null;
    draftProfile = null;
    setView('home');
    refreshPhone();
  });
  bindMobileSafeTap(homeBarWrap, () => {
    if (currentView !== 'home') {
      selectedCharKey = null;
      draftProfile = null;
      setView('home');
      refreshPhone();
    }
  });
  bindMobileSafeTap(btnNavSettings, () => {
    setView('settings');
    refreshPhone();
  });

  const openAddForm = () => {
    addFormCard.classList.toggle('pa-hidden');
  };
  bindMobileSafeTap(btnNavAdd, openAddForm);
  bindMobileSafeTap(btnEmptyManualAdd, openAddForm);
  bindMobileSafeTap(btnCancelEnroll, () => addFormCard.classList.add('pa-hidden'));
  bindMobileSafeTap(btnConfirmEnroll, async () => {
    const name = enrollInput.value.trim();
    if (!name) {
      showToast('请输入要添加的人物名称', 'err');
      return;
    }
    btnConfirmEnroll.disabled = true;
    try {
      await controller.ensureCharacterProfile(name, name, { readWorldInfo: Boolean(chkEnrollLore.checked) });
      enrollInput.value = '';
      addFormCard.classList.add('pa-hidden');
      setView('home');
      showToast(`已添加「${name}」到当前聊天`, 'ok');
      await refreshPhone();
    } catch (err) {
      showToast(`添加失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btnConfirmEnroll.disabled = false;
    }
  });

  const runDialogueScan = async (btn) => {
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = '⏳ 正在扫描对话…';
    try {
      const res = await controller.runPostTurnEvaluation();
      showToast(res?.message || '扫描完成', res?.ok ? 'ok' : 'err');
      await refreshPhone();
    } catch (err) {
      showToast(`扫描失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  };
  bindMobileSafeTap(btnScanDialogue, () => runDialogueScan(btnScanDialogue));
  bindMobileSafeTap(btnEmptyScan, () => runDialogueScan(btnEmptyScan));
  bindMobileSafeTap(btnPurgeNonPerson, async () => {
    btnPurgeNonPerson.disabled = true;
    try {
      const res = await controller.purgeNonPersonProfiles();
      showToast(res?.message || '清理完成', 'ok');
      await refreshPhone();
    } catch (err) {
      showToast(`清理失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btnPurgeNonPerson.disabled = false;
    }
  });

  bindMobileSafeTap(btnNavDelete, async () => {
    if (!selectedCharKey) return;
    await controller.deleteCharacterProfile(selectedCharKey);
    selectedCharKey = null;
    draftProfile = null;
    setView('home');
    showToast('已从当前聊天移除该人物档案', 'ok');
    await refreshPhone();
  });

  chkCharLock.addEventListener('change', async () => {
    if (!selectedCharKey) return;
    await controller.toggleCharacterManualLock(selectedCharKey, Boolean(chkCharLock.checked));
    showToast(chkCharLock.checked ? '已开启纯手动锁定' : '已恢复 AI 自动演化', 'ok');
    await refreshPhone();
  });
  bindMobileSafeTap(btnInjectNow, async () => {
    if (!selectedCharKey) return;
    await controller.applyManualInjectionNow(selectedCharKey);
    showToast('已立即写入下一句心理指令', 'ok');
    await refreshPhone();
  });
  bindMobileSafeTap(btnUnlockAll, async () => {
    if (!selectedCharKey) return;
    await controller.unlockAllLocks(selectedCharKey);
    showToast('已解除全部字段锁定', 'ok');
    await refreshPhone();
  });

  controller.subscribe(() => refreshPhone());
  refreshPhone();
  return true;
}
