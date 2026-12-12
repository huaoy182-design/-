import { createAffectPanel } from './affectPanel.js';
import { setManualAffect } from '../core/cardFields.js';
/** PsycheAtlas · responsive roster and profile editor. */
import { icon, labelButton, rosterEntry, createPortrait } from './atlasView.js';
import {
  EVENT_CUE_TYPES,
  GROSS_STAGES,
  GROSS_STAGE_KEYS,
  HEXACO_KEYS,
  HEXACO_SPECS,
  LIVE_STATE_KEYS,
  LIVE_STATE_SPECS,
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
    lockBtn = el('button', 'pa-lock-btn');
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
  card.style.setProperty('--axis', color);
  numInput.setAttribute('aria-label', label + '数值');
  numInput.step = '0.1';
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
  range.setAttribute('aria-label', label);
  range.step = '0.1';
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
    if (document.activeElement !== range || Number(range.value) !== v) range.value = String(v);
    numInput.value = fmtScore(v);
    card.style.setProperty('--progress', ((v - min) * 100 / (max - min)) + '%');
    onValue(v, debounce);
  };

  range.addEventListener('input', () => emit(Number(range.value), true));
  numInput.addEventListener('change', () => emit(numInput.value === '' ? currentVal : Number(numInput.value), false));
  bindMobileSafeTap(btnM5, () => emit(currentVal - 5, true));
  bindMobileSafeTap(btnM1, () => emit(currentVal - 1, true));
  bindMobileSafeTap(btnP1, () => emit(currentVal + 1, true));
  bindMobileSafeTap(btnP5, () => emit(currentVal + 5, true));

  return {
    el: card,
    sync(val, isLocked = false) {
      currentVal = Number.isFinite(val) ? val : 0;
      if (document.activeElement !== range) range.value = String(currentVal);
      card.style.setProperty('--progress', ((currentVal - min) * 100 / (max - min)) + '%');
      if (document.activeElement !== numInput) numInput.value = fmtScore(currentVal);
      if (lockBtn) {
        card.classList.toggle('pa-slider-card-locked', isLocked);
        lockBtn.classList.toggle('pa-lock-btn-active', isLocked);
        if (lockBtn.getAttribute('aria-pressed') !== String(isLocked)) {
          lockBtn.setAttribute('aria-pressed', String(isLocked));
          labelButton(lockBtn, isLocked ? 'lock' : 'unlock', (isLocked ? '解锁' : '锁定') + label, true);
        }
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
  fabOrb.setAttribute('aria-label', '打开心象图谱');
  fabOrb.append(icon('atlas'));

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

  // ==================== 2. 清爽面板居中弹窗 ====================
  const modalBackdrop = el('dialog', 'pa-hud-root pa-hidden');
  modalBackdrop.id = 'pa-modal-backdrop';

  const phoneFrame = el('div', 'pa-phone-frame');
  modalBackdrop.setAttribute('aria-label', '心象图谱');
  modalBackdrop.setAttribute('aria-modal', 'true');
  const wide = window.matchMedia('(min-width: 820px)');
  let opener = null;
  const setModalOpen = (open) => {
    if (open && !modalBackdrop.open) opener = document.activeElement;
    modalBackdrop.classList.toggle('pa-hidden', !open);
    if (open && !modalBackdrop.open) {
      if (modalBackdrop.showModal) modalBackdrop.showModal();
      else modalBackdrop.setAttribute('open', '');
      btnClosePhone.focus({ preventScroll: true });
    } else if (!open && modalBackdrop.open) {
      if (modalBackdrop.close) modalBackdrop.close();
      else modalBackdrop.removeAttribute('open');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    }
  };
  const dismiss = () => {
    flushChanges();
    isOpen = false;
    setModalOpen(false);
    fabOrb.classList.remove('pa-active');
  };
  modalBackdrop.addEventListener('cancel', (event) => {
    event.preventDefault();
    dismiss();
  });
  setModalOpen(false);
  modalBackdrop.appendChild(phoneFrame);
  document.body.appendChild(modalBackdrop);

  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) dismiss();
  });

  // 顶部状态栏
  const statusBar = el('div', 'pa-phone-statusbar');
  const brand = el('div', 'pa-brand');
  brand.append(icon('atlas'), el('b', '', '心象图谱'), el('span', '', 'PsycheAtlas'));
  const dynamicPill = el('span', 'pa-phone-pill');
  const pillDot = el('span', 'pa-phone-dot');
  const pillLabel = el('span', '', '心象运行中');
  dynamicPill.appendChild(pillDot);
  dynamicPill.appendChild(pillLabel);
  const btnClosePhone = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '×'));
  btnClosePhone.type = 'button';
  labelButton(btnClosePhone, 'close', '关闭图谱', true);
  statusBar.appendChild(brand);
  statusBar.appendChild(dynamicPill);
  statusBar.appendChild(btnClosePhone);
  phoneFrame.appendChild(statusBar);

  // --- 面板统一清爽导航栏 ---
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
  labelButton(btnNavBack, 'back', '返回名录', true);
  labelButton(btnNavAdd, 'add', '添加人物');
  labelButton(btnNavSettings, 'tune', '设置');
  labelButton(btnNavDelete, 'trash', '删除档案', true);
  const desk = el('div', 'pa-desk');
  phoneFrame.appendChild(desk);

  // --- 顶部内联操作反馈条（确保每次点按钮都有清晰可见的即时响应） ---
  const inlineToast = el('div', 'pa-toast pa-hidden', '');
  inlineToast.id = 'pa-inline-toast';
  inlineToast.setAttribute('role', 'status');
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

  // --- 面板屏幕滚动内容区 ---
  const scrollWrap = el('div', 'pa-modal-scroll');
  const viewHome = el('aside', 'pa-roster');
  const viewDetail = el('div', 'pa-detail pa-hidden');
  const viewSettings = el('div', 'pa-settings pa-hidden');
  const main = el('div', 'pa-main');
  const welcome = el('div', 'pa-welcome');
  main.append(navBar, scrollWrap);
  desk.append(viewHome, main);
  scrollWrap.append(welcome, viewDetail, viewSettings);
  const chatName = el('div', 'pa-chat-name');
  const sidebarTop = el('div', 'pa-sidebar-top');
  sidebarTop.append(chatName, btnNavSettings);
  viewHome.append(sidebarTop);

  // ==================== 1. 面板首页（按当前聊天自动隔离，绝不读取角色卡到界面） ====================
  const chatHeaderRow = el('div', 'pa-row-between');
  const chatScopePill = el('span', 'pa-chat-pill', '💬 当前聊天 · 自动隔离');
  const homeActionRow = el('div', 'pa-btn-row');
  const btnPurgeNonPerson = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-phone-icon-btn pa-tap', '🧹 清理非人名')
  );
  btnPurgeNonPerson.type = 'button';
  const btnScanDialogue = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-phone-icon-btn pa-tap', '🔎 扫描出场人物')
  );
  btnScanDialogue.type = 'button';
  labelButton(btnPurgeNonPerson, 'brush', '清理非人名', true);
  labelButton(btnScanDialogue, 'scan', '扫描对话');
  homeActionRow.append(btnScanDialogue, btnNavAdd);
  chatHeaderRow.append(chatScopePill, btnPurgeNonPerson);
  const searchWrap = el('label', 'pa-search');
  const search = el('input', 'pa-input');
  search.type = 'search';
  search.placeholder = '搜索人物';
  search.setAttribute('aria-label', '搜索人物');
  searchWrap.append(icon('search'), search);
  viewHome.append(homeActionRow);
  const denied = el('details','pa-blacklist');
  const blockSummary = el('summary','','黑名单');
  const blockInput = el('input','pa-input');
  blockInput.placeholder = '输入不再自动读取的名字';
  blockInput.setAttribute('aria-label','黑名单名称');
  const blockAdd = el('button','pa-btn','加入黑名单');
  blockAdd.type = 'button';
  const blockList = el('div','pa-block-list');
  denied.append(blockSummary,el('div','pa-muted','适用于全部聊天。保留已有档案，停止自动建档、更新和注入。'),blockInput,blockAdd,blockList);
  viewHome.append(denied);
  const changeBlock = async (name, active) => {
    try {
      await controller.setNameBlocked(name,active);
      if (active) blockInput.value = '';
      await refreshPhone();
    } catch (e) { showToast(e.message,'err'); }
  };
  blockAdd.addEventListener('click',()=>changeBlock(blockInput.value,true));
  blockInput.addEventListener('keydown', e => {
    if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); changeBlock(blockInput.value,true); }
  });
  function renderBlocked(names) {
    blockSummary.textContent = '黑名单 · ' + names.length;
    blockList.replaceChildren(...names.map(name=>{
      const item = el('div','pa-row-between');
      const remove = el('button','pa-btn','解除');
      remove.type = 'button';
      remove.addEventListener('click',()=>changeBlock(name,false));
      item.append(el('span','',name),remove);
      return item;
    }));
  }

  const addFormCard = el('div', 'pa-card pa-hidden');
  addFormCard.appendChild(el('div', 'pa-section-title', '新人物档案'));
  const enrollInput = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  enrollInput.type = 'text';
  enrollInput.placeholder = '输入对话中出现的人物名称…';
  const enrollLoreWrap = el('label', 'pa-switch');
  const chkEnrollLore = /** @type {HTMLInputElement} */ (el('input'));
  chkEnrollLore.type = 'checkbox';
  chkEnrollLore.checked = true;
  enrollLoreWrap.appendChild(chkEnrollLore);
  enrollLoreWrap.appendChild(el('span', '', '用世界书补全档案'));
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
  emptyPhoneBox.appendChild(el('div', 'pa-horizon'));
  emptyPhoneBox.appendChild(el('h2', 'pa-empty-title', '记录第一个出场人物'));
  emptyPhoneBox.appendChild(el('div', 'pa-muted', '扫描当前对话中的人物，或手动添加姓名。每段聊天都有独立的档案。'));
  const btnEmptyScan = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary')
  );
  btnEmptyScan.type = 'button';
  const btnEmptyManualAdd = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '+ 手动添加人物'));
  btnEmptyManualAdd.type = 'button';
  labelButton(btnEmptyScan, 'scan', '扫描对话');
  labelButton(btnEmptyManualAdd, 'add', '手动添加');
  const emptyActions = el('div', 'pa-btn-row');
  emptyActions.append(btnEmptyScan, btnEmptyManualAdd);
  emptyPhoneBox.append(emptyActions);
  welcome.appendChild(emptyPhoneBox);
  const rosterListBox = el('div', 'pa-stack pa-list');
  const rosterNote = el('div', 'pa-roster-note', '对话中出现的具名人物会在这里列出。');
  const sideFoot = el('div', 'pa-sidebar-foot');
  sideFoot.append(icon('book'), el('span', '', '仅显示当前聊天的档案'));
  viewHome.append(chatHeaderRow, searchWrap, rosterListBox, rosterNote, sideFoot);
  search.addEventListener('input', () => renderRoster());
  const portrait = createPortrait();

  // ==================== 2. 人物五层性格维度详情页（点进人物才展示） ====================
  const tabsStrip = el('div', 'pa-tabs-strip');
  const TAB_DEFS = [
    { id: 'live', label: '概览' },
    { id: 'traits', label: '特质' },
    { id: 'adapt', label: '适应' },
    { id: 'narr5p', label: '叙事' },
    { id: 'lots', label: '证据' },
    { id: 'projection', label: '心声' },
  ];
  /** @type {Record<string, { btn: HTMLButtonElement, body: HTMLElement }>} */
  const detailTabs = {};
  for (const t of TAB_DEFS) {
    const b = /** @type {HTMLButtonElement} */ (el('button', 'pa-tab-btn', t.label));
    b.type = 'button';
    const body = el('div', 'pa-stack pa-hidden');
    b.dataset.tab = t.id;
    b.setAttribute('aria-controls', 'pa-panel-' + t.id);
    body.id = 'pa-panel-' + t.id;
    body.classList.add('pa-panel');
    tabsStrip.appendChild(b);
    viewDetail.appendChild(body);
    detailTabs[t.id] = { btn: b, body };
  }
  navBar.insertBefore(tabsStrip, navRightWrap);
  detailTabs.live.body.appendChild(portrait.el);
  let activeTab = 'live';
  const offsets = new Map();

  const switchDetailTab = (id) => {
    offsets.set(activeTab, scrollWrap.scrollTop);
    activeTab = id;
    for (const t of TAB_DEFS) {
      detailTabs[t.id].btn.classList.toggle('pa-tab-btn-active', t.id === id);
      detailTabs[t.id].btn.setAttribute('aria-pressed', String(t.id === id));
      detailTabs[t.id].body.classList.toggle('pa-hidden', t.id !== id);
    }
    scrollWrap.scrollTop = offsets.get(id) || 0;
    if (draftProfile && currentView === 'detail') renderDetail();
    if (id === 'projection' && draftProfile) affectPanel.load();
  };
  for (const t of TAB_DEFS) bindMobileSafeTap(detailTabs[t.id].btn, () => switchDetailTab(t.id));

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
  let rosterChat = '';
  let refreshId = 0;
  let pending = null;
  let saving = 0;
  let renderFrame = null;
  let homeOffset = 0;

  const renderRoster = () => {
    const snap = controller.getRuntimeSnapshot();
    const q = search.value.trim().toLowerCase();
    const chars = cachedChars.filter(c => c.characterName.toLowerCase().includes(q));
    const offset = rosterListBox.scrollTop;
    const focusedKey = rosterListBox.contains(document.activeElement) && document.activeElement.dataset.key;
    const tiles = chars.map(c => {
      const tile = rosterEntry(c, snap.activeCharacterKey === c.characterKey && snap.lastInjectionMeta?.trigger === 'intercept',
        selectedCharKey === c.characterKey && currentView === 'detail');
      bindMobileSafeTap(tile, () => openDetailByKey(c.characterKey));
      return tile;
    });
    rosterListBox.replaceChildren(...tiles);
    rosterNote.classList.toggle('pa-hidden', !!tiles.length);
    rosterNote.textContent = q ? '没找到匹配的人物' : '对话中出现的具名人物会在这里列出。';
    searchWrap.classList.toggle('pa-hidden', !cachedChars.length);
    if (focusedKey) tiles.find(tile => tile.dataset.key === focusedKey)?.focus({ preventScroll: true });
    rosterListBox.scrollTop = offset;
  };

  const openDetailByKey = (charKey) => {
    const target = cachedChars.find((c) => c.characterKey === charKey);
    if (!target) return;
    flushChanges();
    if (currentView === 'home') homeOffset = rosterListBox.scrollTop;
    if (selectedCharKey !== target.characterKey) {
      offsets.clear();
      scrollWrap.scrollTop = 0;
      for (const field of [inpCapsIf,inpCapsThen,inpSchemaBelief,inpSceneTitle,inpSceneKeywords,txtSceneBody,inpRelTarget,inpRelRole,relBalance,inpRelAtt,inpLotsConstruct,inpLotsScore,inpLotsText,inpAddrTerm,inpAddrWhen,inpAddrMin]) field.value = '';
      loreStatusBanner.classList.add('pa-hidden');
    }
    selectedCharKey = target.characterKey;
    draftProfile = normalizeCharacterProfile(target);
    setView('detail');
    switchDetailTab('live');
    renderRoster();
  };

  const setView = (v) => {
    currentView = v;
    desk.dataset.view = v;
    tabsStrip.classList.toggle('pa-hidden', v !== 'detail');
    navBar.classList.toggle('pa-hidden', v === 'home');
    welcome.classList.toggle('pa-hidden', v !== 'home');
    viewDetail.classList.toggle('pa-hidden', v !== 'detail');
    viewSettings.classList.toggle('pa-hidden', v !== 'settings');

    btnNavBack.classList.toggle('pa-hidden', v === 'home');
    btnNavDelete.classList.toggle('pa-hidden', v !== 'detail');

    navTitleEl.textContent = v === 'settings' ? '设置' : draftProfile?.characterName || '人物档案';
    if (v === 'home') rosterListBox.scrollTop = homeOffset;
    scrollWrap.scrollTop = 0;
  };

  // Capture a field's value immediately. Never read from a form after the async queue drains.
  let editorSave = Promise.resolve();
  const flushChanges = () => {
    clearTimeout(saveTimer);
    if (!pending) return editorSave;
    const batch = pending;
    pending = null;
    saving++;
    editorSave = controller.updateCharacterFromUI(batch.key, d => {
      for (const change of batch.actions) change(d);
      return d;
    }, { chatKey: batch.chat, refreshProjection: batch.refresh }).catch(err => {
      showToast('保存失败：' + err.message, 'err');
    }).finally(() => {
      saving--;
      if (!saving && !pending && isOpen) refreshPhone();
    });
    return editorSave;
  };
  controller.setEditorFlush(flushChanges);

  function mutateSelected(mutator, debounce = true, options = {}) {
    if (!selectedCharKey || !draftProfile) return;
    const refresh = options.refreshProjection !== false;
    const key = selectedCharKey;
    const chat = draftProfile.chatKey;
    if (chat !== controller.getRuntimeSnapshot().chatKey) return;
    if (pending && (pending.key !== key || pending.chat !== chat)) flushChanges();
    // These changes are replayed against the latest profile, preserving automatic updates.
    if (!pending) pending = { key, chat, actions: [], refresh };
    pending.refresh = refresh;
    pending.actions.push(mutator);
    mutator(draftProfile);
    if (refresh) {
      const { innerThought, nextBehavior } = synthesizeLiveProjection(draftProfile);
      draftProfile.liveProjection = { innerThought, nextBehavior, updatedAt: Date.now(), source: 'local', manualOverride: false };
    }
    if (!renderFrame) renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      if (isOpen && currentView === 'detail') renderDetail();
    });
    clearTimeout(saveTimer);
    if (debounce) saveTimer = setTimeout(flushChanges, 150);
    else flushChanges();
  }
  window.addEventListener('pagehide', flushChanges);
  phoneFrame.addEventListener('click', e => {
    if (e.target.closest('button:not(.pa-step-btn)')) flushChanges();
  }, true);

  const handleToggleLock = async (path) => {
    if (!selectedCharKey) return;
    await controller.togglePathLock(selectedCharKey, path);
    await refreshPhone();
  };

  // --- 详情页 Tab 1：实时状态与每轮注入预览 ---
  const previewCard = el('div', 'pa-preview-box');
  const previewHead = el('div', 'pa-row-between');
  previewHead.appendChild(el('span', 'pa-section-title', '导演指令预览'));
  const btnToggleRaw = /** @type {HTMLButtonElement} */ (el('button', 'pa-phone-icon-btn', '原文'));
  btnToggleRaw.type = 'button';
  previewHead.appendChild(btnToggleRaw);
  previewCard.appendChild(previewHead);
  const injectStatusBanner = el('div', 'pa-status-banner', '等待发送消息时自动随输入注入主模型（depth=1）');
  previewCard.appendChild(injectStatusBanner);
  const previewLinesBox = el('div', 'pa-stack');
  previewLinesBox.style.gap = '4px';
  const rawPromptPre = el('pre', 'pa-code-preview pa-hidden', '');
  previewCard.appendChild(previewLinesBox);
  previewCard.appendChild(rawPromptPre);
  bindMobileSafeTap(btnToggleRaw, () => {
    const hidden = rawPromptPre.classList.toggle('pa-hidden');
    btnToggleRaw.textContent = hidden ? '原文' : '收起';
  });
  const goAffect = el('button', 'pa-btn', '调整长期情感');
  goAffect.type = 'button';
  bindMobileSafeTap(goAffect, () => {
    offsets.set('projection', 0);
    switchDetailTab('projection');
  });
  previewCard.appendChild(goAffect);
  detailTabs.live.body.appendChild(previewCard);

  const lockCard = el('div', 'pa-card');
  const swCharLockWrap = el('label', 'pa-switch');
  const chkCharLock = /** @type {HTMLInputElement} */ (el('input'));
  chkCharLock.type = 'checkbox';
  swCharLockWrap.appendChild(chkCharLock);
  swCharLockWrap.appendChild(el('span', '', '暂停此人物的自动演化'));
  const lockBtns = el('div', 'pa-btn-grid');
  const btnInjectNow = el('button', 'pa-btn pa-btn-primary', '写入当前指令');
  btnInjectNow.type = 'button';
  const btnUnlockAll = el('button', 'pa-btn', '解除全部锁');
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
      label: sp.label.split(' ')[0],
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
  sdtCard.appendChild(el('div', 'pa-section-title', '基本心理需求 · SDT'));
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
  sceneEnvCard.appendChild(el('div', 'pa-section-title', '场景环境'));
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
  l1Card.appendChild(el('div', 'pa-section-title', '气质基底 · rRST 与 Rothbart'));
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
    const value = txtStimulusNotes.value.trim();
    mutateSelected((d) => { d.layer1_temperament.stimulusNotes = value; }, false);
  });
  l1Card.appendChild(txtStimulusNotes);
  detailTabs.traits.body.appendChild(l1Card);

  const l2Card = el('div', 'pa-card');
  l2Card.appendChild(el('div', 'pa-section-title', '第 2 层 · HEXACO 六因素稳定特质'));
  l2Card.appendChild(el('div', 'pa-section-title', '稳定特质 · HEXACO'));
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
    const value = txtTraitNotes.value.trim();
    mutateSelected((d) => { d.layer2_traits.traitExpressionNotes = value; }, false);
  });
  l2Card.appendChild(btnToggleFacets);
  l2Card.appendChild(facetsWrap);
  l2Card.appendChild(txtTraitNotes);
  detailTabs.traits.body.appendChild(l2Card);

  // --- 详情页 Tab 3：第 3 层适应机制 ---
  const relCard = el('div', 'pa-card');
  relCard.appendChild(el('div', 'pa-section-title', '依恋、人际关系与价值观'));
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
    lockPath: 'schwartz.opennessVsConservation', onToggleLock: handleToggleLock,
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.opennessVsConservation = v; }, deb),
  });
  const slSchTrans = createPrecisionSlider({
    label: '价值观：自我超越 ↔ 自我增强',
    min: -100,
    max: 100,
    color: '#38bdf8',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.transcendenceVsEnhancement = v; }, deb),
    lockPath: 'schwartz.transcendenceVsEnhancement', onToggleLock: handleToggleLock,
  });
  const inpPriorityVals = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpPriorityVals.placeholder = '优先价值观（逗号分隔）';
  inpPriorityVals.addEventListener('change', () => {
    const value = splitList(inpPriorityVals.value);
    mutateSelected((d) => { d.layer3_adaptations.schwartz.priorityValues = value; }, false);
  });
  const inpMotiveGap = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpMotiveGap.placeholder = '外显 vs 内隐动机反差…';
  inpMotiveGap.addEventListener('change', () => {
    const value = inpMotiveGap.value.trim();
    mutateSelected((d) => { d.layer3_adaptations.implicitMotives.explicitVsImplicitGap = value; }, false);
  });
  relCard.appendChild(slAttAnx.el);
  relCard.appendChild(slAttAvd.el);
  relCard.appendChild(slIpcAgency.el);
  relCard.appendChild(slIpcComm.el);
  relCard.appendChild(slSchOpen.el);
  relCard.appendChild(slSchTrans.el);
  relCard.appendChild(inpPriorityVals);
  const motiveCard = el('div','pa-card');
  motiveCard.append(el('div','pa-section-title','内隐动机 · McClelland'));
  const motiveSliders = {};
  for (const [k,label] of [['nAch','成就动机'],['nPow','权力动机'],['nAff','亲和动机']]) {
    const slider = createPrecisionSlider({ label, min: 0, max: 100, color: '#8bd7c8',
      lockPath: 'implicitMotives.' + k, onToggleLock: handleToggleLock,
      onValue: (v, deb) => mutateSelected(d => { d.layer3_adaptations.implicitMotives[k] = v; }, deb),
    });
    motiveCard.append(slider.el);
    motiveSliders[k] = slider;
  }
  motiveCard.append(inpMotiveGap);
  detailTabs.adapt.body.appendChild(motiveCard);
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
    const value = selGross.value;
    mutateSelected((d) => { d.layer3_adaptations.grossRegulation.preferredStage = value; }, false);
  });
  const selVaillant = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const vk of VAILLANT_LEVEL_KEYS) {
    const o = document.createElement('option');
    o.value = vk;
    o.textContent = VAILLANT_LEVELS[vk];
    selVaillant.appendChild(o);
  }
  selVaillant.addEventListener('change', () => {
    const value = selVaillant.value;
    mutateSelected((d) => { d.layer3_adaptations.vaillantDefenses.primaryLevel = value; }, false);
  });
  const inpVaillantMechs = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpVaillantMechs.placeholder = '常用防御机制（逗号分隔）';
  inpVaillantMechs.addEventListener('change', () => {
    const value = splitList(inpVaillantMechs.value);
    mutateSelected((d) => { d.layer3_adaptations.vaillantDefenses.mechanisms = value; }, false);
  });
  copingCard.appendChild(selGross);
  copingCard.appendChild(selVaillant);
  copingCard.appendChild(inpVaillantMechs);
  detailTabs.adapt.body.appendChild(copingCard);

  function cuePicker(label) {
    const picker = el('select','pa-select');
    picker.setAttribute('aria-label', label);
    const names = ['奖励','直接威胁','目标冲突','拒绝','侵犯边界','支持自主','限制自主','肯定能力','否定能力','支持归属','排斥','道德诱惑','公开批评','真诚修复'];
    EVENT_CUE_TYPES.forEach((value,i) => {
      const option = el('option','',names[i] || value);
      option.value = value;
      picker.append(option);
    });
    picker.value = 'rejection';
    return picker;
  }
  const schemaCue = cuePicker('触发图式的事件');

  const capsCard = el('div', 'pa-card');
  capsCard.appendChild(el('div', 'pa-section-title', 'CAPS 条件签名（If…Then…）'));
  const capsListBox = el('div', 'pa-stack');
  const inpCapsIf = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsIf.placeholder = 'If（情境触发）…';
  const inpCapsThen = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsThen.placeholder = 'Then（条件反应）…';
  const btnAddCaps = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加 CAPS 规则'));
  btnAddCaps.type = 'button';
  bindMobileSafeTap(btnAddCaps, () => {
    const ifText = inpCapsIf.value.trim();
    const thenText = inpCapsThen.value.trim();
    if (!ifText || !thenText) return showToast('请填写情境和对应反应', 'err');
    if (draftProfile.layer3_adaptations.capsRules.length >= 12) return showToast('已有 12 条规则，请先移除一项', 'err');
    const newId = createId('caps');
    inpCapsIf.value = '';
    inpCapsThen.value = '';
    mutateSelected((d) => {
      d.layer3_adaptations.capsRules.push({
        id: newId,
        ifCueText: ifText,
        cueTags: [],
        thenBehaviorText: thenText,
        weight: 85,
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
  const btnAddSchema = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加图式'));
  btnAddSchema.type = 'button';
  bindMobileSafeTap(btnAddSchema, () => {
    const schemaType = selSchemaType.value;
    const beliefText = inpSchemaBelief.value.trim();
    if (!beliefText) return showToast('请填写核心信念', 'err');
    const cue = schemaCue.value;
    if (draftProfile.layer3_adaptations.schemas.length >= 10) return showToast('已有 10 条图式，请先移除一项', 'err');
    const newId = createId('sch');
    inpSchemaBelief.value = '';
    mutateSelected((d) => {
      d.layer3_adaptations.schemas.push({
        id: newId,
        schemaType,
        coreBeliefText: beliefText,
        cueTags: [cue],
        activation: 25,
      });
    }, false);
  });
  schemaCard.appendChild(schemaListBox);
  schemaCard.appendChild(selSchemaType);
  schemaCard.append(el('label','pa-label','触发事件'),schemaCue);
  schemaCard.appendChild(inpSchemaBelief);
  schemaCard.appendChild(btnAddSchema);
  detailTabs.adapt.body.appendChild(schemaCard);

  // --- 详情页 Tab 4：第 4 层叙事 + 第 5 层生态与 5P + 不可更改性格底色 ---
  const loreRebtn = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '从世界书补全档案')
  );
  loreRebtn.type = 'button';
  const loreStatusBanner = el('div', 'pa-status-banner pa-hidden', '');
  bindMobileSafeTap(loreRebtn, async () => {
    const targetKeyAtStart = selectedCharKey;
    if (!targetKeyAtStart) return;
    loreRebtn.disabled = true;
    const origText = loreRebtn.textContent;
    loreRebtn.textContent = '正在比对世界书…';
    loreStatusBanner.className = 'pa-status-banner';
    loreStatusBanner.textContent = '正在整理性格、叙事与人物关系…';
    try {
      const res = await controller.bootstrapCharacter(targetKeyAtStart, true);
      if (selectedCharKey !== targetKeyAtStart || (res.profile && rosterChat !== res.profile.chatKey)) return;
      if (res?.profile && selectedCharKey === targetKeyAtStart) {
        draftProfile = normalizeCharacterProfile(res.profile);
        renderDetail();
      }
      const isAiOk = res?.ok === true;
      loreStatusBanner.className = 'pa-status-banner ' + (isAiOk ? 'pa-status-ok' : 'pa-status-err');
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
  coreHead.appendChild(el('span', 'pa-section-title', '性格底色'));
  const coreLockBadge = el('span', 'pa-badge', '待确认');
  coreHead.appendChild(coreLockBadge);
  const txtImmutableCore = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtImmutableCore.rows = 6;
  txtImmutableCore.placeholder = '全面刻画人物性格底色：表里性格与反差、核心价值观与底线、人际/亲密互动模式、说话风格与习惯动作、压力/冲突时的应激反应（宁全勿漏）…';
  txtImmutableCore.addEventListener('change', () => {
    const summary = txtImmutableCore.value.trim().slice(0, 1200);
    mutateSelected(
      (d) => {
        d.immutableCore = {
          ...(d.immutableCore || { locked: false, lockedAt: null }),
          summary,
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
  coreCard.appendChild(el('div', 'pa-muted', '锁定后仅允许手动修改这段文字。'));
  detailTabs.narr5p.body.appendChild(coreCard);

  const narrCard = el('div', 'pa-card');
  narrCard.appendChild(el('div', 'pa-section-title', '叙事身份 · McAdams'));
  const selTone = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_TONES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTone.appendChild(o);
  }
  selTone.addEventListener('change', () => {
    const value = selTone.value;
    mutateSelected((d) => { d.layer4_narrative.sequenceTone = value; }, false);
  });
  const selTheme = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_THEMES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTheme.appendChild(o);
  }
  selTheme.addEventListener('change', () => {
    const value = selTheme.value;
    mutateSelected((d) => { d.layer4_narrative.themeFocus = value; }, false);
  });
  const txtAutoReason = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtAutoReason.placeholder = '自传体推理（过往如何塑造了现在的我）…';
  txtAutoReason.addEventListener('change', () => {
    const value = txtAutoReason.value.trim();
    mutateSelected((d) => { d.layer4_narrative.autobiographicalReasoning = value; }, false);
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
  inpSceneTitle.maxLength = 80;
  const inpSceneKeywords = el('input','pa-input');
  inpSceneKeywords.placeholder = '召回词，用逗号分隔（默认使用标题）';
  const txtSceneBody = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtSceneBody.placeholder = '核场景正文…';
  txtSceneBody.maxLength = 320;
  const btnAddScene = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加核场景'));
  btnAddScene.type = 'button';
  bindMobileSafeTap(btnAddScene, () => {
    const title = inpSceneTitle.value.trim();
    const narrativeText = txtSceneBody.value.trim();
    if (!title && !narrativeText) return showToast('请填写场景标题或正文', 'err');
    const id = createId('scn');
    const type = selSceneType.value;
    const triggers = splitList(inpSceneKeywords.value);
    const triggerKeywords = triggers.length ? triggers : [title || narrativeText.slice(0, 12)];
    if (triggerKeywords.length > 8) return showToast('每个场景最多使用 8 个召回词', 'err');
    if (draftProfile.layer4_narrative.nuclearScenes.length >= 10) return showToast('已有 10 个场景，请先移除一项', 'err');
    mutateSelected((d) => {
      d.layer4_narrative.nuclearScenes.push({
        id, type, title: title || '核场景', narrativeText,
        triggerKeywords,
      });
    }, false);
    inpSceneTitle.value = '';
    inpSceneKeywords.value = '';
    txtSceneBody.value = '';
  });
  narrCard.appendChild(selTone);
  narrCard.appendChild(selTheme);
  narrCard.appendChild(txtAutoReason);
  narrCard.appendChild(scenesListBox);
  narrCard.appendChild(selSceneType);
  narrCard.append(inpSceneTitle,inpSceneKeywords);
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
    f.firstChild.htmlFor = inp.id = createId('pa-field');
    return { f, inp };
  };
  const eco5pCard = el('div', 'pa-card');
  eco5pCard.appendChild(el('div', 'pa-section-title', '生态环境与 5P'));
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
  const ecologyFields = {};
  eco5pCard.append(fMicro.f);
  for (const [key, label, ph] of [
    ['mesosystem', '中系统', '家庭、学校与同伴间的联系'],
    ['exosystem', '外系统', '间接影响人物的制度与环境'],
    ['chronosystem', '时间系统', '人生变化与时代背景'],
  ]) {
    const field = mkTxt(label, ph, value => mutateSelected(d => {
      d.layer5_ecology5p.ecology[key] = value.trim();
    },false));
    ecologyFields[key] = field.inp;
    eco5pCard.append(field.f);
  }
  for (const x of [fMacro, fPresenting, fPredisp, fPrecip, fPerpet, fProtect]) eco5pCard.appendChild(x.f);
  detailTabs.narr5p.body.appendChild(eco5pCard);

  // --- 第 5 层扩展：微系统社会关系网络（SVG 放射图谱 + 关系列表 + 手动添加）---
  const socialNetCard = el('div', 'pa-card');
  const socialNetHead = el('div', 'pa-row-between');
  socialNetHead.appendChild(el('span', 'pa-section-title', '人物关系图'));
  const socialNetCountBadge = el('span', 'pa-badge', '0 节点');
  socialNetHead.appendChild(socialNetCountBadge);
  socialNetCard.appendChild(socialNetHead);
  socialNetCard.appendChild(
    el('div', 'pa-muted', '绿线表示亲近，粉线表示恋爱，红色虚线表示冲突。点击已建档的人物可切换档案。'),
  );
  const socialGraphBox = el('div', 'pa-social-graph');
  socialNetCard.appendChild(socialGraphBox);
  const socialListBox = el('div', 'pa-stack');
  socialNetCard.appendChild(socialListBox);

  const socialAddWrap = el('div', 'pa-item-card');
  socialAddWrap.appendChild(el('div', 'pa-label', '手动添加关系节点'));
  const inpRelTarget = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpRelTarget.maxLength = 32;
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
  relNumRow.classList.add('pa-relation-values');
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
  const relBalance = el('input','pa-input');
  relBalance.type = 'number';
  relBalance.min = '-100';
  relBalance.max = '100';
  relBalance.placeholder = '主导权 −100（对方）至 100（自己）';
  const btnAddSocial = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary pa-btn-full', '+ 添加关系节点'));
  btnAddSocial.type = 'button';
  bindMobileSafeTap(btnAddSocial, () => {
    const tName = inpRelTarget.value.trim();
    if (!tName) {
      showToast('请输入关联人物姓名', 'err');
      return;
    }
    const network = draftProfile.layer5_ecology5p.socialNetwork;
    if (tName.toLowerCase() === draftProfile.characterName.toLowerCase()) return showToast('请选择另一位人物', 'err');
    if (network.length >= 24 && !network.some(r => r.targetName.toLowerCase() === tName.toLowerCase())) {
      return showToast('已有 24 条关系，请先移除一项', 'err');
    }
    const rType = selRelType.value || 'other';
    const rRole = inpRelRole.value.trim() || SOCIAL_RELATION_TYPES[rType] || '关联人物';
    const closeness = clamp(Number(inpRelClose.value), 0, 100, 60);
    const tension = clamp(Number(inpRelTension.value), 0, 100, 20);
    const attitude = inpRelAtt.value.trim();
    const powerBalance = clamp(Number(relBalance.value), -100, 100, 0);
    const relId = createId('rel');
    mutateSelected((d) => {
      const prev = Array.isArray(d.layer5_ecology5p.socialNetwork) ? d.layer5_ecology5p.socialNetwork : [];
      const filtered = prev.filter((x) => x.targetName.toLowerCase() !== tName.toLowerCase());
      filtered.push({
        id: relId,
        targetName: tName,
        relationType: rType,
        roleLabel: rRole,
        closeness,
        tension,
        powerBalance,
        attitude,
        source: 'manual',
        updatedAt: Date.now(),
      });
      d.layer5_ecology5p.socialNetwork = filtered;
    }, false);
    inpRelTarget.value = '';
    inpRelRole.value = '';
    inpRelAtt.value = '';
    relBalance.value = '';
    showToast(`已添加关系节点：${tName}`, 'ok');
  });
  for (const x of [inpRelTarget, selRelType, inpRelRole, relNumRow, relBalance, inpRelAtt, btnAddSocial]) {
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
  const btnAddLots = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 记录证据并重算 S−O'));
  btnAddLots.type = 'button';
  bindMobileSafeTap(btnAddLots, () => {
    const construct = inpLotsConstruct.value.trim();
    const evidence = inpLotsText.value.trim();
    if (!construct && !evidence) return showToast('请填写构念或证据原文', 'err');
    const rawScore = inpLotsScore.value.trim();
    const id = createId('lots');
    const source = selLotsSource.value;
    mutateSelected((d) => {
      d.lots.records.push({
        id, source,
        reporter: source === 'S' ? d.characterName : '观察者',
        construct: construct || '情绪表现',
        score: rawScore === '' ? null : round1(clamp(Number(rawScore), 0, 100, 50)),
        text: evidence,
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
  const btnEvalNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '评估本轮'));
  btnEvalNow.type = 'button';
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
  projHead.appendChild(el('span', 'pa-section-title', '心声与行动'));
  const projSourceBadge = el('span', 'pa-badge pa-badge-ok', '结合数值推演');
  projHead.appendChild(projSourceBadge);
  const projMetricsLine = el('div', 'pa-muted', '');

  const lblThought = el('div', 'pa-label', '内心想法');
  const txtInnerThought = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtInnerThought.rows = 3;
  txtInnerThought.placeholder = '每轮填表或微调数值后自动生成，也可直接手动改写…';

  const lblNextBeh = el('div', 'pa-label', '接下来的行为');
  const txtNextBehavior = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtNextBehavior.rows = 3;
  txtNextBehavior.placeholder = '结合当前情绪张力与防御机制推演接下来的语气、动作与回应策略…';

  const saveManualProjection = () => {
    const innerThought = txtInnerThought.value.trim().slice(0, 320);
    const nextBehavior = txtNextBehavior.value.trim().slice(0, 320);
    mutateSelected(
      (d) => {
        d.liveProjection = {
        innerThought, nextBehavior,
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
  const btnResynthProj = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '重新推演'));
  btnResynthProj.type = 'button';
  const btnApplyProjNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '保存并写入'));
  btnApplyProjNow.type = 'button';
  bindMobileSafeTap(btnResynthProj, async () => {
    if (!selectedCharKey) return;
    btnResynthProj.disabled = true;
    const requestKey = selectedCharKey;
    const orig = btnResynthProj.textContent;
    btnResynthProj.textContent = '正在结合剧情与数值推演…';
    try {
      const res = await controller.resynthesizeLiveProjection(selectedCharKey);
      if (res?.profile && requestKey === selectedCharKey && rosterChat === res.profile.chatKey) {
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
    const chatAtStart = rosterChat;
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
    if (selectedCharKey !== targetKeyAtStart || controller.getRuntimeSnapshot().chatKey !== chatAtStart) return;
    await controller.applyManualInjectionNow(targetKeyAtStart);
    reportInjection();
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
    el('div','pa-muted','改写后将保留这段心声，直到你重新推演或调整相关参数。'),
  );
  detailTabs.projection.body.appendChild(projCard);

  const affectPanel = createAffectPanel({
    controller, el, createPrecisionSlider, mutateSelected, handleToggleLock, showToast,
    getProfile: () => draftProfile, flush: flushChanges, refresh: () => refreshPhone(),
  });
  const ltCard = affectPanel.card;

  // --- 活人感：关系表现、角色称呼谱、生活切片与本轮脉冲观测 ---
  const rapCard = el('div', 'pa-card');
  const rapHead = el('div', 'pa-row-between');
  rapHead.appendChild(el('span', 'pa-section-title', '关系与称呼'));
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
    onValue: (v, deb) => mutateSelected(d => setManualAffect(d, 'affection', v), deb),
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
    onValue: (v, deb) => mutateSelected(d => setManualAffect(d, 'dependence', v), deb),
    onToggleLock: handleToggleLock,
  });

  const inpLifeSlice = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLifeSlice.type = 'text';
  inpLifeSlice.placeholder = '今日生活切片（例如：刚在茶楼喝到一杯偏苦的茶…）';
  inpLifeSlice.addEventListener('change', () => {
    const text = inpLifeSlice.value.trim().slice(0,180);
    mutateSelected(
      (d) => {
        d.rapport.lifeSlice = {
          date: new Date().toISOString().slice(0, 10),
          text,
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
  const btnAddAddr = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-full', '+ 添加角色专属称呼'));
  btnAddAddr.type = 'button';
  bindMobileSafeTap(btnAddAddr, () => {
    const term = inpAddrTerm.value.trim();
    if (!term) return;
    if (draftProfile.rapport.addressLadder.length >= 80) return showToast('已有 80 个称呼，请先移除一项', 'err');
    const minInt = Number(inpAddrMin.value);
    const id = createId('addr');
    const when = inpAddrWhen.value.trim().slice(0,80);
    mutateSelected(
      (d) => {
        d.rapport.removedTerms = d.rapport.removedTerms.filter(x => x !== term);
        d.rapport.addressLadder.push({
        id,
          term: term.slice(0, 24),
        when,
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
  addrListBox.classList.add('pa-address-list');
  rapCard.appendChild(addrListBox);
  rapCard.appendChild(inpAddrTerm);
  rapCard.appendChild(inpAddrWhen);
  rapCard.appendChild(inpAddrMin);
  rapCard.appendChild(btnAddAddr);
  detailTabs.projection.body.appendChild(rapCard);

  const casualCard = el('div', 'pa-card');
  casualCard.appendChild(el('div', 'pa-section-title', '随口记忆'));
  const casualListBox = el('div', 'pa-stack');
  casualListBox.classList.add('pa-memory-list');
  casualCard.append(el('div','pa-muted','按人物与话题召回。约定到期时提示跟进，提示次数不代表模型已经说出口。'),casualListBox);
  detailTabs.projection.body.appendChild(casualCard);

  // ==================== 3. 独立「⚙️ 设置与 API」页（世界书索引 + API + 系统开关） ====================
  const worldCard = el('div', 'pa-card');
  worldCard.appendChild(el('div', 'pa-section-title', '世界书索引'));
  const btnInspectWorld = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '检测已启用的世界书')
  );
  btnInspectWorld.type = 'button';
  const worldStatusBanner = el('div', 'pa-status-banner pa-hidden', '');
  worldCard.appendChild(btnInspectWorld);
  worldCard.appendChild(worldStatusBanner);
  viewSettings.appendChild(worldCard);

  const apiSetCard = el('div', 'pa-card');
  apiSetCard.appendChild(el('div', 'pa-section-title', '模型连接'));
  const fBaseUrl = mkTxt('Base URL（末尾含 /v1）', 'https://api.openai.com/v1', () => {});
  const fApiKey = mkTxt('API Key', 'sk-...', () => {});
  fApiKey.inp.type = 'password';
  const btnFetchModels = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '获取模型列表')
  );
  btnFetchModels.type = 'button';
  const apiProbeBanner = el('div', 'pa-status-banner pa-hidden', '');
  const selModels = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selModels.appendChild(el('option', '', '-- 点上方按钮自动索引模型 --'));
  const fModelName = mkTxt('模型名称（可点选或手填）', 'gemini-2.5-flash / deepseek-chat', () => {});
  const apiBtns = el('div', 'pa-btn-grid');
  const btnSaveApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '保存配置'));
  btnSaveApi.type = 'button';
  const btnTestApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '测试连接'));
  btnTestApi.type = 'button';
  apiBtns.appendChild(btnSaveApi);
  apiBtns.appendChild(btnTestApi);
  apiSetCard.appendChild(fBaseUrl.f);
  apiSetCard.appendChild(fApiKey.f);
  apiSetCard.appendChild(btnFetchModels);
  apiSetCard.appendChild(apiProbeBanner);
  apiSetCard.appendChild(selModels);
  apiSetCard.appendChild(fModelName.f);
  const timeout = mkTxt('上游等待时间（秒）','180',()=>{});
  timeout.inp.type = 'number';
  timeout.inp.min = '30';
  timeout.inp.max = '900';
  timeout.inp.setAttribute('aria-label','上游等待时间');
  apiSetCard.append(timeout.f, el('div','pa-muted','每次请求可等待 30 至 900 秒。上游主动断开仍会结束请求。'));
  apiSetCard.appendChild(apiBtns);
  viewSettings.appendChild(apiSetCard);

  const sysCard = el('div', 'pa-card');
  sysCard.appendChild(el('div', 'pa-section-title', '运行设置'));
  const mkSwitch = (text) => {
    const lbl = el('label', 'pa-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = mkSwitch('启用心象图谱');
  const swAutoEval = mkSwitch('回复后自动更新状态与证据');
  const swAutoEnroll = mkSwitch('自动识别人物并比对世界书');
  const swShowHud = mkSwitch('显示悬浮图标');
  const btnResetOrbInSettings = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-full', '重置悬浮位置')
  );
  btnResetOrbInSettings.type = 'button';
  sysCard.appendChild(swEnabled.lbl);
  sysCard.appendChild(swAutoEval.lbl);
  sysCard.appendChild(swAutoEnroll.lbl);
  sysCard.appendChild(swShowHud.lbl);
  sysCard.appendChild(btnResetOrbInSettings);
  viewSettings.appendChild(sysCard);

  const liveSetCard = el('div', 'pa-card');
  liveSetCard.appendChild(el('div', 'pa-section-title', '表达与互动'));
  const swLiveEnabled = mkSwitch('启用动态称呼、情绪与随口回忆');
  const swIntimacyEnabled = mkSwitch('按世界观与场景调整亲密互动');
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
  selExprMode.appendChild(Object.assign(document.createElement('option'), { value: 'im', textContent: '表达模式：即时聊天 IM' }));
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

  const samplingTip = el('div','pa-muted','关闭现实时间后，角色将沿用剧情中的时间线。');
  const fBudget = mkTxt('导演指令字数上限（400–3200）','1350', () => {});
  Object.assign(fBudget.inp, {type:'number', min:'400', max:'3200'});
  sysCard.append(fBudget.f);
  const btnCompileWorldInSettings = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '编译本会话的互动库')
  );
  btnCompileWorldInSettings.type = 'button';
  const worldCompileBanner = el('div', 'pa-status-banner', '当前聊天：内置 72 条跨题材无道具原语（可点上方一键按世界观本土化，全角色共享）');
  bindMobileSafeTap(btnCompileWorldInSettings, async () => {
    btnCompileWorldInSettings.disabled = true;
    const orig = btnCompileWorldInSettings.textContent;
    btnCompileWorldInSettings.textContent = '正在分批编译 (1/3)…';
    worldCompileBanner.className = 'pa-status-banner';
    worldCompileBanner.textContent = '正在按世界观分批本土化 36 条代表互动原语（不阻塞聊天，请稍候）…';
    try {
      await saveSettingsFromPhone();
      const res = await controller.compileChatWorldPrimitives({
        onProgress: (done, total, count) => {
          btnCompileWorldInSettings.textContent = `编译中 ${Math.min(done + 1, total)}/${total} (已得 ${count} 条)…`;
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
  backupCard.appendChild(el('div', 'pa-section-title', '备份与还原'));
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
  backupCard.appendChild(el('div', 'pa-muted', '备份包含所有会话的档案、记忆和互动库。API 连接配置仅保留在本机。'));
  const backupBanner = el('div','pa-status-banner pa-hidden');
  backupCard.append(backupBanner);
  const apiFields = [timeout.inp, fBaseUrl.inp, fApiKey.inp, fModelName.inp];
  let apiDirty = false;
  apiFields.forEach(input => input.addEventListener('input', () => { apiDirty = true; }));

  viewSettings.appendChild(backupCard);

  const saveSettingsFromPhone = async (saveApi = true) => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swEnabled.chk.checked);
    next.autoEvaluateOnMessage = Boolean(swAutoEval.chk.checked);
    next.autoEnrollOnChat = Boolean(swAutoEnroll.chk.checked);
    next.showFloatingHud = Boolean(swShowHud.chk.checked);
    next.maxPromptChars = Number(fBudget.inp.value) || 1350;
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
    if (saveApi) {
      next.api.baseUrl = fBaseUrl.inp.value.trim();
      next.api.apiKey = fApiKey.inp.value.trim();
      next.api.model = fModelName.inp.value.trim();
      next.api.timeoutMs = (Number(timeout.inp.value) || 180) * 1000;
      apiDirty = false;
    }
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
    fBudget.inp,
  ]) {
    c.addEventListener('change', () => {
    saveSettingsFromPhone(false).catch((err) => {
        showToast(`保存设置失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      });
    });
  }
  bindMobileSafeTap(btnResetOrbInSettings, async () => {
    try {
      if (!swShowHud.chk.checked) {
        swShowHud.chk.checked = true;
        await saveSettingsFromPhone(false);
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
    btnInspectWorld.textContent = '正在索引世界书…';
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
    btnFetchModels.textContent = '正在索引模型…';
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
      selModels.appendChild(Object.assign(el('option', '', '选择模型（共 ' + r.models.length + ' 个）'), {value:''}));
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
    btnTestApi.textContent = '测试中…';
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
    if (!confirm('导入会更新同名档案和对应会话的记忆，保留本机 API 配置。确认继续？')) return;
    try {
      const r = await controller.importBackupJson(await f.text());
      const message = r.ok ? '已还原 ' + r.count + ' 个人物档案' : '导入失败：' + r.error;
      backupBanner.className = 'pa-status-banner ' + (r.ok ? 'pa-status-ok' : 'pa-status-err');
      backupBanner.textContent = message;
      showToast(message, r.ok ? 'ok' : 'err');
    } catch (err) {
      showToast('无法导入：' + err.message, 'err');
    }
  });

  // ==================== 详情渲染与面板整体刷新 ====================
  // Editing only redraws the active tab. The other five sections keep their DOM intact.
  const reportInjection = () => {
    const snap = controller.getRuntimeSnapshot();
    if (!snap.settings.enabled) showToast('引擎已暂停，未写入指令', 'err');
    else if (!snap.lastInjectionMeta?.ok) showToast('指令已生成，宿主接口未就绪', 'err');
    else showToast('已更新酒馆指令，生成时会按在场人物重新计算', 'ok');
  };
  let memoryRequest = 0;
  const pagePairs = [
    [detailTabs.live.body,[previewCard, lockCard, liveAffectCard, sceneEnvCard],[sdtCard]],
    [detailTabs.traits.body,[l1Card],[l2Card]],
    [detailTabs.adapt.body,[relCard,copingCard],[motiveCard,capsCard,schemaCard]],
    [detailTabs.narr5p.body,[loreRebtn,loreStatusBanner,coreCard,narrCard],[socialNetCard,eco5pCard]],
    [detailTabs.lots.body,[discCard,histCard],[lotsAddCard]],
    [detailTabs.projection.body,[ltCard,casualCard],[projCard,rapCard]],
    [viewSettings,[sysCard,apiSetCard,worldCard,backupCard],[liveSetCard]],
  ];
  for (const [page, left, right] of pagePairs) {
    const grid = el('div','pa-columns');
    const a = el('div','pa-stack');
    const b = el('div','pa-stack');
    a.append(...left);
    b.append(...right);
    grid.append(a, b);
    page.append(grid);
  }
  for (const [input, label] of [[selTone,'叙事基调'], [selTheme,'叙事主题'], [selSceneType,'新场景类型'],
    [selGross,'情绪调节阶段'],[selVaillant,'防御层级'],[inpRelClose,'亲近程度'],[inpRelTension,'关系张力']]) {
    const field = el('label', 'pa-field');
    input.before(field);
    field.append(el('span','pa-label', label), input);
  }
  // The first column keeps an overview of the four live measurements above the controls.
  liveAffectCard.parentElement.prepend(liveAffectCard);
  liveAffectCard.classList.add('pa-pulses');
  sdtCard.parentElement.prepend(previewCard, lockCard);
  selModels.firstChild.value = '';
  for (const [field, name] of [[selGross,'情绪调节阶段'],[selVaillant,'心理防御层级'],[selSchemaType,'图式类型'],
    [selTone,'叙事基调'],[selTheme,'叙事主题'],[selSceneType,'场景类型'],[selRelType,'关系类型'],[selLotsSource,'证据来源'],
    [selModels,'可用模型'],[selWorldTag,'世界观'],[selExprMode,'表达模式'],[selTimeSource,'时间来源'],[selThoughtMode,'心声模式']]) {
    field.setAttribute('aria-label',name);
  }
  for (const field of phoneFrame.querySelectorAll('input[placeholder], textarea[placeholder]')) {
    if (!field.hasAttribute('aria-label') && !field.labels.length) field.setAttribute('aria-label', field.placeholder);
  }
  for (const title of phoneFrame.querySelectorAll('.pa-section-title')) {
    const text = title.textContent;
    const glyph = /关系图|动机|人际/.test(text) ? 'network' : /情绪|需求|长期|特质|气质/.test(text) ? 'pulse'
      : /设置|连接|互动/.test(text) ? 'tune' : /心声|性格/.test(text) ? 'moon' : 'book';
    title.prepend(icon(glyph));
  }
  const isEditing = input => document.activeElement === input;

  // Limit the expensive preview calculation to the active profile and screen.
  const renderDetail = () => {
    if (!draftProfile) return;
    const p = draftProfile;
    navTitleEl.textContent = p.characterName;

    const locks = p.manualLocks || { characterLocked: false, lockedPaths: [] };
    const lockSet = new Set(locks.lockedPaths || []);
    const allLocked = locks.characterLocked === true;
    if (activeTab === 'live') {
      portrait.sync(p);
      const snapNow = controller.getRuntimeSnapshot();
      const preview = buildLivePreview(p, { maxChars: snapNow.settings.maxPromptChars });
      clear(previewLinesBox);
      for (const line of preview.previewLines) {
        previewLinesBox.appendChild(el('div', 'pa-preview-line', line));
      }
      const meta = snapNow?.lastInjectionMeta;
      const isTarget = meta?.targets?.includes(p.characterName);
      const ready = snapNow.settings.enabled;
      injectStatusBanner.className = 'pa-status-banner';
      if (!ready) {
        injectStatusBanner.textContent = '引擎已暂停';
      } else if (isTarget && meta.chars > 0) {
        injectStatusBanner.classList.add(meta.ok ? 'pa-status-ok' : 'pa-status-err');
        const verb = meta.trigger === 'intercept' ? '生成前已写入' : '已更新酒馆指令';
        injectStatusBanner.textContent = meta.ok ? verb + ' · ' + meta.chars + ' 字 · 深度 ' + meta.depth + ' · ' + meta.targets.join('、') : '酒馆接口未就绪，仅显示预览';
      } else {
        injectStatusBanner.textContent = '本地预览 · 人物在场时随消息写入';
      }
      rawPromptPre.textContent = ready && isTarget && snapNow.lastInjectedPrompt || preview.promptPreview;
      chkCharLock.checked = allLocked;

      for (const k of LIVE_STATE_KEYS) liveSliders[k].sync(p.layer3_adaptations.state[k], allLocked || lockSet.has(`state.${k}`));
      for (const k of SDT_KEYS) sdtSliders[k].sync(p.layer3_adaptations.state.sdt[k], allLocked || lockSet.has(`state.sdt.${k}`));
      sliderFriction.sync(p.layer5_ecology5p.sceneFriction, allLocked || lockSet.has('layer5.sceneFriction'));
      sliderSupport.sync(p.layer5_ecology5p.availableSupport, allLocked || lockSet.has('layer5.availableSupport'));
      return;
    }
    if (activeTab === 'traits') {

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
      return;
    }
    if (activeTab === 'adapt') {

      slAttAnx.sync(p.layer3_adaptations.attachment.anxiety, allLocked || lockSet.has('attachment.anxiety'));
      slAttAvd.sync(p.layer3_adaptations.attachment.avoidance, allLocked || lockSet.has('attachment.avoidance'));
      slIpcAgency.sync(p.layer3_adaptations.ipc.agency, allLocked || lockSet.has('ipc.agency'));
      slIpcComm.sync(p.layer3_adaptations.ipc.communion, allLocked || lockSet.has('ipc.communion'));
      slSchOpen.sync(p.layer3_adaptations.schwartz.opennessVsConservation, allLocked || lockSet.has('schwartz.opennessVsConservation'));
      slSchTrans.sync(p.layer3_adaptations.schwartz.transcendenceVsEnhancement, allLocked || lockSet.has('schwartz.transcendenceVsEnhancement'));
      for (const [k, slider] of Object.entries(motiveSliders)) {
        slider.sync(p.layer3_adaptations.implicitMotives[k], allLocked || lockSet.has('implicitMotives.' + k));
      }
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
          bindMobileSafeTap(del, () => mutateSelected((d) => {
            d.layer3_adaptations.schemas = d.layer3_adaptations.schemas.filter((x) => x.id !== s.id);
          }, false));
          top.appendChild(del);
          item.appendChild(top);
          item.appendChild(el('div', 'pa-muted', s.coreBeliefText));
          schemaListBox.appendChild(item);
        }
      }
      return;
    }
    if (activeTab === 'narr5p') {

      const ic = p.immutableCore || { summary: '', locked: false };
      if (document.activeElement !== txtImmutableCore) txtImmutableCore.value = ic.summary || '';
      coreLockBadge.className = `pa-badge ${ic.locked ? 'pa-badge-warn' : ''}`;
      coreLockBadge.textContent = ic.locked ? '已锁定' : '待确认';
      btnConfirmCore.textContent = ic.locked ? '保存并保持锁定' : '确认并锁定性格底色';
    }
    if (activeTab === 'projection') {

      const stNow = p.layer3_adaptations.state;
      const proj = p.liveProjection || {};
      const synthFallback = synthesizeLiveProjection(p);
      projMetricsLine.textContent = `当前数值：效价 ${fmtScore(stNow.valence)} · 唤醒 ${fmtScore(stNow.arousal)} · 精力 ${fmtScore(stNow.energy)} · 张力 ${fmtScore(stNow.tension)} ｜ ${synthFallback.summaryBadge}`;
      projSourceBadge.className = `pa-badge ${proj.source === 'manual' ? 'pa-badge-warn' : 'pa-badge-ok'}`;
      projSourceBadge.textContent =
        proj.source === 'manual' ? '已手动改写' : proj.source === 'ai' ? 'AI 结合数值生成' : '数值实时推演';
      if (document.activeElement !== txtInnerThought) {
        txtInnerThought.value = proj.source === 'local' ? synthFallback.innerThought : proj.innerThought || synthFallback.innerThought;
      }
      if (document.activeElement !== txtNextBehavior) {
        txtNextBehavior.value = proj.source === 'local' ? synthFallback.nextBehavior : proj.nextBehavior || synthFallback.nextBehavior;
      }

      const moodInfo = deriveMoodTag(p);
      const addrInfo = selectAddressTerm(p, moodInfo);
      moodTagBadge.textContent = addrInfo.term ? `气场：${moodInfo.label} · 倾向「${addrInfo.term}」` : `气场：${moodInfo.label}`;
      const lastTrace = controller.getRuntimeSnapshot().lastLivelinessTrace;
      const trace = lastTrace?.characterName === p.characterName ? lastTrace : null;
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

      affectPanel.render(p);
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
          bindMobileSafeTap(del, () =>
            mutateSelected(
              (d) => {
                d.rapport.removedTerms.push(a.term);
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

      const request = ++memoryRequest;
      controller.getChatLiveliness().then((chatLive) => {
        if (request !== memoryRequest || activeTab !== 'projection' || p.characterKey !== selectedCharKey) return;
        clear(casualListBox);
        const mems = (chatLive?.casualMemories || []).filter(m=>!m.owners.length || m.owners.includes(p.characterKey));
        if (mems.length === 0) {
          casualListBox.appendChild(el('div', 'pa-muted', '暂无随口记忆（聊天中随口提到的喜好/计划会自动收集）'));
        } else {
          for (const m of mems.slice().reverse()) {
            const item = el('div', 'pa-item-card');
            const top = el('div', 'pa-row-between');
            const promise = m.kind === 'promise';
            const status = {open:m.overdue?'等待跟进':'待履行',asked:'已提示跟进',done:'已履行',cancelled:'已取消'};
            top.appendChild(el('span', 'pa-badge', promise ? status[m.status] : '已提示 ' + m.recalledCount + ' 次'));
            if (promise) {
              const finish = el('button','pa-btn',m.status === 'done' ? '重新开启' : '标记履行');
              finish.type = 'button';
              finish.addEventListener('click', async () => {
                await controller.setPromiseStatus(m.id, m.status==='done'?'open':'done');
                renderDetail();
              });
              top.append(finish);
            }
            const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
            del.type = 'button';
            bindMobileSafeTap(del, async () => {
              await controller.deleteCasualMemory(m.id);
              renderDetail();
            });
            top.appendChild(del);
            item.appendChild(top);
            item.appendChild(el('div', '', m.text));
            if (promise && m.dueAt && controller.getRuntimeSnapshot().settings.liveliness.timeSource === 'real')
              item.append(el('div','pa-muted','约定时间 · ' + new Date(m.dueAt).toLocaleString()));
            casualListBox.appendChild(item);
          }
        }
      }).catch(() => {});
      return;
    }
    if (activeTab === 'narr5p') {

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
          bindMobileSafeTap(del, () => mutateSelected((d) => {
            d.layer4_narrative.nuclearScenes = d.layer4_narrative.nuclearScenes.filter((x) => x.id !== sc.id);
          }, false));
          top.appendChild(del);
          item.appendChild(top);
          item.appendChild(el('div', 'pa-muted', sc.narrativeText));
          if (sc.triggerKeywords?.length) item.appendChild(el('div','pa-muted','召回词 · ' + sc.triggerKeywords.join('、')));
          scenesListBox.appendChild(item);
        }
      }

      if (document.activeElement !== fMicro.inp) fMicro.inp.value = p.layer5_ecology5p.ecology.microsystem || '';
      if (document.activeElement !== fMacro.inp) fMacro.inp.value = p.layer5_ecology5p.ecology.macrosystem || '';
      for (const [key, field] of Object.entries(ecologyFields)) {
        if (!isEditing(field)) field.value = p.layer5_ecology5p.ecology[key] || '';
      }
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
        socialGraphBox.appendChild(el('div', 'pa-muted', '暂无关系。比对世界书或添加一个关联人物即可生成图谱。'));
      } else {
        const SVG_NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 320 220');
        svg.setAttribute('class', 'pa-social-svg');
        const cx = 160;
        const cy = 110;
        const shown = socialList.slice(0, 8);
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
          if (rel.roleLabel && shown.length <= 5) {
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
          g.setAttribute('role', 'button');
          g.setAttribute('tabindex', '0');
          g.setAttribute('aria-label', '打开' + rel.targetName + '的档案');
          g.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openDetailByKey(linkedProf.characterKey);
            }
          });
            g.addEventListener('click', () => {
              openDetailByKey(linkedProf.characterKey);
            });
          }
          const circle = document.createElementNS(SVG_NS, 'circle');
          circle.setAttribute('cx', String(Math.round(nx)));
          circle.setAttribute('cy', String(Math.round(ny)));
          circle.setAttribute('r', linkedProf ? '18' : '15');
          circle.setAttribute('fill', linkedProf ? '#205054' : '#20354c');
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
        centerCircle.setAttribute('fill', '#23605d');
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
            bindMobileSafeTap(btnJump, () => openDetailByKey(linkedProf.characterKey));
            right.appendChild(btnJump);
          }
          const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
          del.type = 'button';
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
      return;
    }
    if (activeTab !== 'lots') return;
    p.lots.discrepancies = recomputeLotsDiscrepancies(p.lots.records);

    clear(discListBox);
    const discs = p.lots.discrepancies || [];
    if (discs.length === 0) {
      discListBox.appendChild(el('div', 'pa-muted', '暂无配对的 S 与 O 偏差'));
    } else {
      for (const d of discs) {
        const item = el('div', 'pa-item-card');
    const deltaStr = d.deltaSO === null ? '待配对' : (d.deltaSO > 0 ? '+' : '') + fmtScore(d.deltaSO);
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
        const remove = el('button','pa-btn pa-btn-danger','移除证据');
        remove.type = 'button';
        bindMobileSafeTap(remove, () => mutateSelected(d => {
          d.lots.records = d.lots.records.filter(x => x.id !== r.id);
        }, false, { refreshProjection: false }));
        item.append(remove);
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
      item.append(icon('atlas'), el('span', '', '心象图谱'));
      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); item.click(); }
      });
      bindMobileSafeTap(item, () => {
        if (typeof externalOpenPhoneFn === 'function') externalOpenPhoneFn();
      });
      menu.appendChild(item);
    }
  };
  ensureWandEntry();

  const refreshPhone = async () => {
    ensureWandEntry();
    const id = ++refreshId;
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);

    applyOrbState(settings.showFloatingHud !== false);
    fabOrb.classList.toggle('pa-active', isOpen);

    const allChars = await controller.getAllCharacters();
    if (id !== refreshId || snap.chatKey !== controller.getRuntimeSnapshot().chatKey) return;
    if (rosterChat !== snap.chatKey) {
      flushChanges();
      rosterChat = snap.chatKey;
      selectedCharKey = null;
      draftProfile = null;
      search.value = '';
      addFormCard.classList.add('pa-hidden');
      enrollInput.value = '';
      worldStatusBanner.classList.add('pa-hidden');
      worldCompileBanner.className = 'pa-status-banner';
      worldCompileBanner.textContent = '当前聊天可使用 72 条内置互动。';
      if (currentView !== 'settings') setView('home');
    }
    cachedChars = Array.isArray(allChars) ? allChars : [];
    if (allChars.length > 0) {
      fabBadge.textContent = String(allChars.length);
      fabBadge.classList.remove('pa-hidden');
    } else {
      fabBadge.classList.add('pa-hidden');
    }

    pillDot.classList.toggle('pa-phone-dot-off', settings.enabled === false);
    pillLabel.textContent = settings.enabled ? '运行中' : '已暂停';
    chatName.textContent = snap.chatIdentity?.rawChatId || '等待打开聊天';
    chatName.title = chatName.textContent;
    renderBlocked(settings.blockedNames);
    chatScopePill.textContent = '人物名录 · ' + allChars.length;
    desk.classList.toggle('pa-has-people', Boolean(allChars.length));
    homeActionRow.classList.toggle('pa-empty-actions', !allChars.length);
    btnPurgeNonPerson.classList.toggle('pa-hidden', !allChars.length);
    sideFoot.classList.toggle('pa-hidden', !allChars.length);
    if (!isOpen) return;
    if (currentView === 'settings') {

      swEnabled.chk.checked = settings.enabled !== false;
      swAutoEval.chk.checked = settings.autoEvaluateOnMessage !== false;
      swAutoEnroll.chk.checked = settings.autoEnrollOnChat !== false;
      swShowHud.chk.checked = settings.showFloatingHud !== false;
      swLiveEnabled.chk.checked = settings.liveliness?.enabled !== false;
      swIntimacyEnabled.chk.checked = settings.liveliness?.intimacyInteractionEnabled !== false;
      selWorldTag.value = settings.liveliness?.worldTagOverride || 'auto';
      selExprMode.value = settings.liveliness?.expressionMode === 'im' ? 'im' : 'narrative';
      controller.getChatLiveliness().then((cl) => {
        if (id !== refreshId) return;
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
      if (!isEditing(fBudget.inp)) fBudget.inp.value = String(settings.maxPromptChars);
      if (!apiDirty) {
        if (!isEditing(fBaseUrl.inp)) fBaseUrl.inp.value = settings.api.baseUrl || '';
        if (!isEditing(fApiKey.inp)) fApiKey.inp.value = settings.api.apiKey || '';
        if (!isEditing(timeout.inp)) timeout.inp.value = String(settings.api.timeoutMs / 1000);
        if (!isEditing(fModelName.inp)) fModelName.inp.value = settings.api.model || '';
      }
    }
    if (currentView === 'detail') {
      const found = allChars.find(c => c.characterKey === selectedCharKey);
      if (!found) {
        selectedCharKey = null;
        draftProfile = null;
        setView('home');
      } else if (!pending && !saving) {
        draftProfile = normalizeCharacterProfile(found);
        renderDetail();
      }
    }
    if (currentView === 'home' && wide.matches && allChars.length) {
      const first = allChars.find(c => c.characterKey === snap.activeCharacterKey) || allChars[0];
      openDetailByKey(first.characterKey);
    } else {
      renderRoster();
    }
  };
  wide.addEventListener?.('change', () => {
    if (isOpen) refreshPhone();
  });

  // ==================== 参照 st-yuzi-phone 的悬浮图标 Pointer Events 拖拽/点击 ====================
  const togglePhoneOpen = () => {
    if (isOpen) {
    dismiss();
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

  // ==================== 面板导航与交互事件 ====================
  const openToHome = async () => {
    isOpen = true;
    search.value = '';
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

  bindMobileSafeTap(btnClosePhone, dismiss);
  bindMobileSafeTap(btnNavBack, () => {
    selectedCharKey = null;
    draftProfile = null;
    setView('home');
    refreshPhone();
  });
  bindMobileSafeTap(btnNavSettings, () => {
    flushChanges();
    setView('settings');
    renderRoster();
    refreshPhone();
  });

  const openAddForm = () => {
    if (!checkRoster()) return;
    if (!wide.matches && currentView !== 'home') setView('home');
    if (!addFormCard.classList.toggle('pa-hidden')) enrollInput.focus();
  };
  enrollInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) btnConfirmEnroll.click();
  });
  const checkRoster = () => {
    if (!controller.getRuntimeSnapshot().chatIdentity.hasActiveChat) {
      showToast('请先在酒馆中打开一个聊天', 'err');
      return false;
    }
    return true;
  };
  bindMobileSafeTap(btnNavAdd, openAddForm);
  bindMobileSafeTap(btnEmptyManualAdd, openAddForm);
  bindMobileSafeTap(btnCancelEnroll, () => addFormCard.classList.add('pa-hidden'));
  bindMobileSafeTap(btnConfirmEnroll, async () => {
    if (!checkRoster()) return;
    const name = enrollInput.value.trim();
    if (!name) {
      showToast('请输入要添加的人物名称', 'err');
      return;
    }
    if (cachedChars.some(c => c.characterName.toLowerCase() === name.toLowerCase())) {
      showToast('该人物已在名录中', 'err');
      return;
    }
    const chat = rosterChat;
    btnConfirmEnroll.disabled = true;
    try {
      const saved = await controller.ensureCharacterProfile(name, name, { readWorldInfo: Boolean(chkEnrollLore.checked) });
      if (rosterChat !== chat) return;
      search.value = '';
      enrollInput.value = '';
      addFormCard.classList.add('pa-hidden');
      showToast(chkEnrollLore.checked ? controller.getRuntimeSnapshot().statusMessage : '已添加 ' + name, 'ok');
      await refreshPhone();
      if (saved && isOpen) openDetailByKey(saved.characterKey);
    } catch (err) {
      showToast(`添加失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      btnConfirmEnroll.disabled = false;
    }
  });

  const runDialogueScan = async (btn) => {
    if (!checkRoster()) return;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = '正在扫描对话…';
    try {
    const res = await controller.runPostTurnEvaluation({ scanOnly: true });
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
    if (!confirm('清理会删除当前聊天中疑似非人名的档案，特殊姓名也可能被误判。建议先备份。继续清理？')) return;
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
    if (!confirm('确定从当前聊天删除「' + draftProfile.characterName + '」的档案？')) return;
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
    reportInjection();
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
