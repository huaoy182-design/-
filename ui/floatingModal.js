/**
 * @fileoverview PsycheAtlas v1.0.0 手机端防吞点击全屏居中弹窗 + 五层渐进式角色心理画像调音台。
 * 严格遵循：初始角色名录为空 → 录入新角色 → 点进角色卡片才展开 5 层属性视图，所有数值与文本均支持随时手动微调与锁定。
 */

import {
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
import { buildLivePreview } from '../core/directorBuilder.js';
import { recomputeLotsDiscrepancies } from '../core/narrativeLots.js';

/** @type {(() => Promise<void>) | null} */
let externalOpenAndResetFn = null;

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
  let lastFire = 0;
  const invoke = (ev) => {
    const now = Date.now();
    if (now - lastFire < 320) return;
    lastFire = now;
    handler(ev);
  };
  target.addEventListener(
    'touchend',
    (e) => {
      e.stopPropagation();
      invoke(e);
    },
    { passive: true },
  );
  target.addEventListener('click', (e) => {
    e.stopPropagation();
    invoke(e);
  });
}

export async function forceOpenAndResetModal() {
  if (typeof externalOpenAndResetFn === 'function') {
    await externalOpenAndResetFn();
  }
}

/**
 * 构建通用精细滑块卡片（支持 ±5 / ±1 / 滑块 / 直接手输数字 / 可选单路径🔒锁定）。
 */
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
    lockBtn.title = '单独锁定/解锁此参数';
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
        lockBtn.textContent = isLocked ? '🔒已锁' : '🔓';
      }
    },
  };
}

export function mountFloatingModal(controller) {
  if (typeof document === 'undefined' || !document.body || !controller) return false;
  if (document.getElementById('pa-fab-host')) return true;

  // ==================== 1. 分离式悬浮胶囊 ====================
  const fabHost = el('div', 'pa-hud-root');
  fabHost.id = 'pa-fab-host';
  let posRight = 12;
  let posBottom = 104;

  const applyFabPos = (rightPx, bottomPx, visible = true) => {
    let offRight = Math.round(rightPx);
    let offBottom = Math.round(bottomPx);
    if (typeof window !== 'undefined' && document.body) {
      try {
        const cs = window.getComputedStyle(document.body);
        const trapped =
          (cs.transform && cs.transform !== 'none') ||
          (cs.filter && cs.filter !== 'none') ||
          (cs.backdropFilter && cs.backdropFilter !== 'none');
        if (trapped) {
          const br = document.body.getBoundingClientRect();
          offRight = Math.round(rightPx - (window.innerWidth - br.right));
          offBottom = Math.round(bottomPx - (window.innerHeight - br.bottom));
        }
      } catch {
        // ignore
      }
    }
    fabHost.style.cssText =
      `position:fixed !important;right:${offRight}px !important;bottom:${offBottom}px !important;` +
      'top:auto !important;left:auto !important;width:auto !important;height:auto !important;' +
      'z-index:2147483640 !important;box-sizing:border-box !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;transform:none !important;' +
      `display:${visible ? 'block' : 'none'} !important;`;
  };

  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('pa_hud_pos_v1') : null;
    if (raw && typeof window !== 'undefined' && window.innerWidth > 120) {
      const p = JSON.parse(raw);
      if (p && Number.isFinite(p.right) && Number.isFinite(p.bottom)) {
        posRight = clamp(p.right, 6, Math.max(6, window.innerWidth - 140), 12);
        posBottom = clamp(p.bottom, 64, Math.max(64, window.innerHeight - 80), 104);
      }
    }
  } catch {
    // ignore
  }
  applyFabPos(posRight, posBottom, true);

  const fabShell = el('div', 'pa-fab-shell');
  fabShell.style.cssText =
    'display:inline-flex !important;align-items:stretch !important;max-width:calc(100vw - 20px) !important;' +
    'border-radius:999px !important;border:1.5px solid #818cf8 !important;' +
    'background:linear-gradient(135deg,rgba(15,23,42,0.96),rgba(30,27,75,0.95)) !important;' +
    'box-shadow:0 8px 24px rgba(0,0,0,0.68),0 0 14px rgba(129,140,248,0.35) !important;' +
    'backdrop-filter:blur(12px) !important;overflow:hidden !important;pointer-events:auto !important;';

  const fabGrip = el('span', 'pa-fab-grip', '⠿');
  const fabOpenBtn = /** @type {HTMLButtonElement} */ (el('button', 'pa-fab-open'));
  fabOpenBtn.type = 'button';
  const fabText = el('span', '', '🧠 心象图谱');
  fabText.style.cssText = 'color:#f8fafc !important;font-size:12px !important;font-weight:700 !important;';
  fabOpenBtn.appendChild(fabText);

  fabShell.appendChild(fabGrip);
  fabShell.appendChild(fabOpenBtn);
  fabHost.appendChild(fabShell);
  document.body.appendChild(fabHost);

  // ==================== 2. 独立全屏居中遮罩弹窗 ====================
  const modalBackdrop = el('div', 'pa-hud-root pa-hidden');
  modalBackdrop.id = 'pa-modal-backdrop';
  const modalDialog = el('div', 'pa-modal-dialog');
  modalDialog.style.cssText =
    'width:min(440px,calc(100vw - 20px)) !important;max-height:min(88vh,740px) !important;' +
    'display:flex !important;flex-direction:column !important;gap:10px !important;padding:14px !important;' +
    'border-radius:18px !important;border:1px solid rgba(129,140,248,0.5) !important;' +
    'background:linear-gradient(165deg,rgba(11,15,29,0.98),rgba(23,20,52,0.98)) !important;' +
    'color:#e2e8f0 !important;box-shadow:0 22px 56px rgba(0,0,0,0.86) !important;' +
    'box-sizing:border-box !important;overflow:hidden !important;pointer-events:auto !important;';

  const setModalOpen = (open) => {
    modalBackdrop.classList.toggle('pa-hidden', !open);
    if (open && document.body && document.body.lastElementChild !== modalBackdrop) {
      document.body.appendChild(modalBackdrop);
    }
    let topPx = 0;
    let leftPx = 0;
    let vpW = '100vw';
    let vpH = '100dvh';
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
          vpH = `${window.innerHeight}px`;
        }
      } catch {
        // ignore
      }
    }
    modalBackdrop.style.cssText =
      `position:fixed !important;top:${topPx}px !important;left:${leftPx}px !important;` +
      `width:${vpW} !important;height:${vpH} !important;` +
      'z-index:2147483646 !important;background:rgba(2,6,23,0.75) !important;' +
      'backdrop-filter:blur(5px) !important;padding:10px !important;box-sizing:border-box !important;' +
      'align-items:center !important;justify-content:center !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;' +
      `display:${open ? 'flex' : 'none'} !important;`;
  };
  setModalOpen(false);
  modalBackdrop.appendChild(modalDialog);
  document.body.appendChild(modalBackdrop);

  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) {
      isOpen = false;
      setModalOpen(false);
    }
  });

  // 顶栏
  const header = el('div', 'pa-modal-header');
  const brand = el('div', 'pa-brand-wrap');
  brand.appendChild(el('span', 'pa-brand-title', '🧠 PsycheAtlas 心象图谱'));
  brand.appendChild(el('span', 'pa-ver-pill', 'v1.0.0'));
  const headerRight = el('div', 'pa-btn-row');
  const btnGoSettings = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚙️ API设置'));
  btnGoSettings.type = 'button';
  btnGoSettings.style.minHeight = '32px';
  btnGoSettings.style.padding = '3px 10px';
  btnGoSettings.style.fontSize = '11px';
  const btnClose = /** @type {HTMLButtonElement} */ (el('button', 'pa-icon-btn', '×'));
  btnClose.type = 'button';
  headerRight.appendChild(btnGoSettings);
  headerRight.appendChild(btnClose);
  header.appendChild(brand);
  header.appendChild(headerRight);
  modalDialog.appendChild(header);

  const statusBanner = el('div', 'pa-status-banner', '心象图谱已就绪');
  modalDialog.appendChild(statusBanner);

  const scrollWrap = el('div', 'pa-modal-scroll');
  modalDialog.appendChild(scrollWrap);

  const viewRoster = el('div', 'pa-stack');
  const viewDetail = el('div', 'pa-stack pa-hidden');
  const viewSettings = el('div', 'pa-stack pa-hidden');
  scrollWrap.appendChild(viewRoster);
  scrollWrap.appendChild(viewDetail);
  scrollWrap.appendChild(viewSettings);

  // ==================== 视图 A：角色名录主页（初始完全空白） ====================
  const rosterTop = el('div', 'pa-row-between');
  const rosterTitle = el('span', 'pa-section-title', '📋 已录入角色名录 (0)');
  const btnToggleEnroll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '➕ 录入新角色'));
  btnToggleEnroll.type = 'button';
  btnToggleEnroll.style.minHeight = '32px';
  rosterTop.appendChild(rosterTitle);
  rosterTop.appendChild(btnToggleEnroll);
  viewRoster.appendChild(rosterTop);

  const enrollBox = el('div', 'pa-card pa-hidden');
  enrollBox.appendChild(el('div', 'pa-section-title', '➕ 录入新角色并建立五层心理学档案'));
  const enrollSelect = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  const enrollInput = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  enrollInput.type = 'text';
  enrollInput.placeholder = '输入新角色名称（如：林 / 美咲）';
  const enrollLoreWrap = el('label', 'pa-switch');
  const chkEnrollLore = /** @type {HTMLInputElement} */ (el('input'));
  chkEnrollLore.type = 'checkbox';
  chkEnrollLore.checked = true;
  enrollLoreWrap.appendChild(chkEnrollLore);
  enrollLoreWrap.appendChild(el('span', '', '同时读取角色卡/世界书自动抽取五层画像'));
  const enrollBtns = el('div', 'pa-btn-grid');
  const btnConfirmEnroll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '✅ 确认录入'));
  btnConfirmEnroll.type = 'button';
  const btnCancelEnroll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '取消'));
  btnCancelEnroll.type = 'button';
  enrollBtns.appendChild(btnConfirmEnroll);
  enrollBtns.appendChild(btnCancelEnroll);
  enrollBox.appendChild(enrollSelect);
  enrollBox.appendChild(enrollInput);
  enrollBox.appendChild(enrollLoreWrap);
  enrollBox.appendChild(enrollBtns);
  viewRoster.appendChild(enrollBox);

  const quickEnrollBox = el('div', 'pa-card pa-hidden');
  const quickEnrollBtn = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '✨ 一键录入当前聊天角色（读取世界书）')
  );
  quickEnrollBtn.type = 'button';
  quickEnrollBox.appendChild(quickEnrollBtn);
  viewRoster.appendChild(quickEnrollBox);

  const emptyRosterBox = el('div', 'pa-empty-roster');
  emptyRosterBox.appendChild(el('div', 'pa-empty-icon', '📭'));
  emptyRosterBox.appendChild(el('div', 'pa-empty-title', '当前尚未录入任何角色'));
  emptyRosterBox.appendChild(
    el('div', 'pa-muted', '初始界面保持空白。请先录入新角色，点击进入角色卡片后即可按 5 个现代心理学层级查看并微调全部属性。'),
  );
  viewRoster.appendChild(emptyRosterBox);

  const rosterListBox = el('div', 'pa-stack pa-hidden');
  viewRoster.appendChild(rosterListBox);

  // ==================== 视图 B：角色详情页（5 层渐进式子页，点进角色才显示） ====================
  const backBar = el('div', 'pa-back-bar');
  const btnBackRoster = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '← 返回列表'));
  btnBackRoster.type = 'button';
  btnBackRoster.style.minHeight = '32px';
  const detailTitle = el('span', 'pa-slider-name', '');
  const btnRemoveChar = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '🗑️ 移除'));
  btnRemoveChar.type = 'button';
  btnRemoveChar.style.minHeight = '32px';
  btnRemoveChar.style.fontSize = '11px';
  backBar.appendChild(btnBackRoster);
  backBar.appendChild(detailTitle);
  backBar.appendChild(btnRemoveChar);
  viewDetail.appendChild(backBar);

  const tabsStrip = el('div', 'pa-tabs-strip');
  const TAB_DEFS = [
    { id: 'live', label: '⚡ 实时状态' },
    { id: 'traits', label: '🧬 气质特质' },
    { id: 'adapt', label: '🧠 适应机制' },
    { id: 'narr5p', label: '📖 叙事与5P' },
    { id: 'lots', label: '🔍 LOTS互证' },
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

  let activeDetailTab = 'live';
  const switchDetailTab = (id) => {
    activeDetailTab = id;
    for (const t of TAB_DEFS) {
      detailTabs[t.id].btn.classList.toggle('pa-tab-btn-active', t.id === id);
      detailTabs[t.id].body.classList.toggle('pa-hidden', t.id !== id);
    }
    scrollWrap.scrollTop = 0;
  };
  for (const t of TAB_DEFS) {
    bindMobileSafeTap(detailTabs[t.id].btn, () => switchDetailTab(t.id));
  }
  switchDetailTab('live');

  // --- 状态变量 ---
  let isOpen = false;
  /** @type {'roster' | 'detail' | 'settings'} */
  let currentView = 'roster';
  /** @type {string | null} */
  let selectedCharKey = null;
  /** @type {any} */
  let draftProfile = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;

  const setView = (v) => {
    currentView = v;
    viewRoster.classList.toggle('pa-hidden', v !== 'roster');
    viewDetail.classList.toggle('pa-hidden', v !== 'detail');
    viewSettings.classList.toggle('pa-hidden', v !== 'settings');
    scrollWrap.scrollTop = 0;
  };

  function mutateSelected(mutator, debounce = true) {
    if (!selectedCharKey || !draftProfile) return;
    mutator(draftProfile);
    draftProfile.lots.discrepancies = recomputeLotsDiscrepancies(draftProfile.lots.records);
    renderDetail();

    const targetKey = selectedCharKey;
    const commit = () => {
      controller.updateCharacterFromUI(targetKey, (d) => {
        mutator(d);
        return d;
      });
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
    await refreshModal();
  };

  // ==================== Tab 1：⚡ 实时状态 + 导演预览 + 手动锁 ====================
  const previewCard = el('div', 'pa-preview-box');
  const previewHead = el('div', 'pa-row-between');
  previewHead.appendChild(el('span', 'pa-section-title', '🎭 0ms 实时五层心理导演预览'));
  const btnToggleRaw = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '原文'));
  btnToggleRaw.type = 'button';
  btnToggleRaw.style.minHeight = '26px';
  btnToggleRaw.style.padding = '2px 8px';
  btnToggleRaw.style.fontSize = '11px';
  previewHead.appendChild(btnToggleRaw);
  previewCard.appendChild(previewHead);
  const previewLinesBox = el('div', 'pa-stack');
  previewLinesBox.style.gap = '4px';
  const rawPromptPre = el('pre', 'pa-code-preview pa-hidden', '');
  previewCard.appendChild(previewLinesBox);
  previewCard.appendChild(rawPromptPre);
  bindMobileSafeTap(btnToggleRaw, () => rawPromptPre.classList.toggle('pa-hidden'));
  detailTabs.live.body.appendChild(previewCard);

  const lockControlCard = el('div', 'pa-card');
  const swCharLockWrap = el('label', 'pa-switch');
  const chkCharLock = /** @type {HTMLInputElement} */ (el('input'));
  chkCharLock.type = 'checkbox';
  swCharLockWrap.appendChild(chkCharLock);
  swCharLockWrap.appendChild(el('span', '', '🔒 开启「纯手动控场锁定」（冻结 AI 对此角色的自动数值演化）'));
  const lockBtns = el('div', 'pa-btn-grid');
  const btnInjectNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '⚡ 立即写入下一句提示词'));
  btnInjectNow.type = 'button';
  const btnUnlockAll = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '🔓 解除全部参数锁'));
  btnUnlockAll.type = 'button';
  lockBtns.appendChild(btnInjectNow);
  lockBtns.appendChild(btnUnlockAll);
  lockControlCard.appendChild(swCharLockWrap);
  lockControlCard.appendChild(lockBtns);
  detailTabs.live.body.appendChild(lockControlCard);

  const liveAffectCard = el('div', 'pa-card');
  liveAffectCard.appendChild(el('div', 'pa-section-title', '🌊 瞬时情绪脉冲（效价 / 唤醒 / 精力 / 内在张力）'));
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
  sdtCard.appendChild(el('div', 'pa-section-title', '⚖️ SDT 三大基本心理需求（满足与受挫独立追踪）'));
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
  sceneEnvCard.appendChild(el('div', 'pa-section-title', '🌍 当前场景生态阻力与可用支持（第 5 层实时调节）'));
  const sliderFriction = createPrecisionSlider({
    label: '当前环境阻力 (Friction)',
    min: 0,
    max: 100,
    color: '#f43f5e',
    lockPath: 'layer5.sceneFriction',
    onValue: (v, deb) => mutateSelected((d) => { d.layer5_ecology5p.sceneFriction = v; }, deb),
    onToggleLock: handleToggleLock,
  });
  const sliderSupport = createPrecisionSlider({
    label: '当前可用支持 (Support)',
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

  // ==================== Tab 2：🧬 第 1 层气质 + 第 2 层 HEXACO 24分面 ====================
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
  txtStimulusNotes.placeholder = '刺激意义与躯体特质注释（文字锚点：例如“对突然拔高的声音应激”）';
  txtStimulusNotes.addEventListener('change', () => {
    mutateSelected((d) => { d.layer1_temperament.stimulusNotes = txtStimulusNotes.value.trim(); }, false);
  });
  l1Card.appendChild(el('label', 'pa-label', '刺激意义与躯体注释（文字）'));
  l1Card.appendChild(txtStimulusNotes);
  detailTabs.traits.body.appendChild(l1Card);

  const l2Card = el('div', 'pa-card');
  l2Card.appendChild(el('div', 'pa-section-title', '第 2 层 · HEXACO 六因素稳定特质（拒绝二分类型标签）'));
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

  const btnToggleFacets = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-full', '🔬 展开 / 收起 24 细分侧面覆写（留空则继承主维度）'));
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
  txtTraitNotes.placeholder = '特质具身表现锚点（例如“高尽责但表现为默默替人善后而非说教”）';
  txtTraitNotes.addEventListener('change', () => {
    mutateSelected((d) => { d.layer2_traits.traitExpressionNotes = txtTraitNotes.value.trim(); }, false);
  });
  l2Card.appendChild(btnToggleFacets);
  l2Card.appendChild(facetsWrap);
  l2Card.appendChild(el('label', 'pa-label', '特质具身表现锚点（文字）'));
  l2Card.appendChild(txtTraitNotes);
  detailTabs.traits.body.appendChild(l2Card);

  // ==================== Tab 3：🧠 第 3 层特征性适应（依恋/IPC/Schwartz/CAPS/图式/Gross/Vaillant） ====================
  const relCard = el('div', 'pa-card');
  relCard.appendChild(el('div', 'pa-section-title', '💞 成人依恋、IPC 人际环与 Schwartz 价值观双轴'));
  const slAttAnx = createPrecisionSlider({
    label: '依恋焦虑 (怕被抛弃)',
    min: 0,
    max: 100,
    color: '#f472b6',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.attachment.anxiety = v; }, deb),
  });
  const slAttAvd = createPrecisionSlider({
    label: '依恋回避 (排斥过度亲密)',
    min: 0,
    max: 100,
    color: '#60a5fa',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.attachment.avoidance = v; }, deb),
  });
  const slIpcAgency = createPrecisionSlider({
    label: 'IPC 支配–顺从 Agency',
    min: -100,
    max: 100,
    color: '#fb923c',
    hint: '-100顺从退让 ↔ +100支配主导',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.ipc.agency = v; }, deb),
  });
  const slIpcComm = createPrecisionSlider({
    label: 'IPC 友善–敌对 Communion',
    min: -100,
    max: 100,
    color: '#34d399',
    hint: '-100疏离敌对 ↔ +100温暖亲和',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.ipc.communion = v; }, deb),
  });
  const slSchOpen = createPrecisionSlider({
    label: 'Schwartz 开放变革 ↔ 保守',
    min: -100,
    max: 100,
    color: '#c084fc',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.opennessVsConservation = v; }, deb),
  });
  const slSchTrans = createPrecisionSlider({
    label: 'Schwartz 自我超越 ↔ 自我增强',
    min: -100,
    max: 100,
    color: '#38bdf8',
    onValue: (v, deb) => mutateSelected((d) => { d.layer3_adaptations.schwartz.transcendenceVsEnhancement = v; }, deb),
  });
  const inpPriorityVals = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpPriorityVals.placeholder = '优先价值观标签（逗号分隔，如：自主, 仁慈, 成就）';
  inpPriorityVals.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.schwartz.priorityValues = splitList(inpPriorityVals.value); }, false);
  });
  const inpMotiveGap = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpMotiveGap.placeholder = 'McClelland 外显 vs 内隐动机反差（如：嘴上说随缘，潜意识极度渴望被认可）';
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

  // Gross & Vaillant
  const copingCard = el('div', 'pa-card');
  copingCard.appendChild(el('div', 'pa-section-title', '🛡️ Gross 情绪调节与 Vaillant 四级防御（离散分类）'));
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
  inpVaillantMechs.placeholder = '常用防御机制（逗号分隔，如：理智化, 幽默, 被动攻击）';
  inpVaillantMechs.addEventListener('change', () => {
    mutateSelected((d) => { d.layer3_adaptations.vaillantDefenses.mechanisms = splitList(inpVaillantMechs.value); }, false);
  });
  copingCard.appendChild(el('label', 'pa-label', 'Gross 主导情绪调节阶段'));
  copingCard.appendChild(selGross);
  copingCard.appendChild(el('label', 'pa-label', 'Vaillant 防御层级'));
  copingCard.appendChild(selVaillant);
  copingCard.appendChild(inpVaillantMechs);
  detailTabs.adapt.body.appendChild(copingCard);

  // CAPS If-Then 规则卡片
  const capsCard = el('div', 'pa-card');
  capsCard.appendChild(el('div', 'pa-section-title', '⚡ CAPS 条件签名（If…Then… 情境反应规则）'));
  const capsListBox = el('div', 'pa-stack');
  const inpCapsIf = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsIf.placeholder = 'If（情境触发）：如“当众被质疑或冷落”';
  const inpCapsThen = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpCapsThen.placeholder = 'Then（条件反应）：如“立刻语气变冷礼貌收尾，事后反复反刍”';
  const btnAddCaps = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加 CAPS 规则'));
  btnAddCaps.type = 'button';
  bindMobileSafeTap(btnAddCaps, () => {
    const ifTxt = inpCapsIf.value.trim();
    const thenTxt = inpCapsThen.value.trim();
    if (!ifTxt || !thenTxt) return;
    mutateSelected((d) => {
      d.layer3_adaptations.capsRules.push({
        id: createId('caps'),
        ifCueText: ifTxt,
        cueTags: [],
        thenBehaviorText: thenTxt,
        weight: 70,
        threshold: 60,
        cooldownTurns: 2,
        lastTriggeredTurn: -10,
        active: false,
      });
    }, false);
    inpCapsIf.value = '';
    inpCapsThen.value = '';
  });
  capsCard.appendChild(capsListBox);
  capsCard.appendChild(inpCapsIf);
  capsCard.appendChild(inpCapsThen);
  capsCard.appendChild(btnAddCaps);
  detailTabs.adapt.body.appendChild(capsCard);

  // Young 18 图式列表
  const schemaCard = el('div', 'pa-card');
  schemaCard.appendChild(el('div', 'pa-section-title', '🧩 Beck / Young 核心图式（原句 + 当轮激活度）'));
  const schemaListBox = el('div', 'pa-stack');
  const selSchemaType = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const st of YOUNG_SCHEMA_TYPES) {
    const o = document.createElement('option');
    o.value = st;
    o.textContent = st;
    selSchemaType.appendChild(o);
  }
  const inpSchemaBelief = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpSchemaBelief.placeholder = '核心信念原句（如：如果我不够完美，就会被抛弃）';
  const btnAddSchema = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加图式'));
  btnAddSchema.type = 'button';
  bindMobileSafeTap(btnAddSchema, () => {
    const belief = inpSchemaBelief.value.trim();
    if (!belief) return;
    mutateSelected((d) => {
      d.layer3_adaptations.schemas.push({
        id: createId('sch'),
        schemaType: selSchemaType.value,
        coreBeliefText: belief,
        cueTags: [],
        activation: 25,
      });
    }, false);
    inpSchemaBelief.value = '';
  });
  schemaCard.appendChild(schemaListBox);
  schemaCard.appendChild(selSchemaType);
  schemaCard.appendChild(inpSchemaBelief);
  schemaCard.appendChild(btnAddSchema);
  detailTabs.adapt.body.appendChild(schemaCard);

  // ==================== Tab 4：📖 第 4 层叙事身份 + 第 5 层生态与 5P ====================
  const loreRebtn = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '✨ 重新从角色卡与世界书抽取五层画像')
  );
  loreRebtn.type = 'button';
  bindMobileSafeTap(loreRebtn, async () => {
    if (!selectedCharKey) return;
    loreRebtn.disabled = true;
    statusBanner.textContent = '正在从角色卡与世界书深度抽取五层画像…';
    try {
      const r = await controller.bootstrapCharacter(selectedCharKey, true);
      statusBanner.textContent = r.message;
      await refreshModal();
    } finally {
      loreRebtn.disabled = false;
    }
  });
  detailTabs.narr5p.body.appendChild(loreRebtn);

  const narrCard = el('div', 'pa-card');
  narrCard.appendChild(el('div', 'pa-section-title', '📖 第 4 层 · McAdams 整合性叙事身份（纯文字锚点）'));
  const selTone = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_TONES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTone.appendChild(o);
  }
  selTone.addEventListener('change', () => {
    mutateSelected((d) => { d.layer4_narrative.sequenceTone = selTone.value; }, false);
  });
  const selTheme = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, v] of Object.entries(NARRATIVE_THEMES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = v;
    selTheme.appendChild(o);
  }
  selTheme.addEventListener('change', () => {
    mutateSelected((d) => { d.layer4_narrative.themeFocus = selTheme.value; }, false);
  });
  const txtAutoReason = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtAutoReason.placeholder = '自传体推理（角色如何总结“过往经历如何塑造了现在的我”）';
  txtAutoReason.addEventListener('change', () => {
    mutateSelected((d) => { d.layer4_narrative.autobiographicalReasoning = txtAutoReason.value.trim(); }, false);
  });

  const scenesListBox = el('div', 'pa-stack');
  const selSceneType = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, label] of [
    ['turning_point', '转折点 (Turning Point)'],
    ['high_point', '高峰体验 (High Point)'],
    ['low_point', '低谷体验 (Low Point)'],
  ]) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = label;
    selSceneType.appendChild(o);
  }
  const inpSceneTitle = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpSceneTitle.placeholder = '核场景标题（如：那次雨夜失约）';
  const txtSceneBody = /** @type {HTMLTextAreaElement} */ (el('textarea', 'pa-textarea'));
  txtSceneBody.placeholder = '核场景叙事正文与触发关键词…';
  const btnAddScene = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 添加核场景'));
  btnAddScene.type = 'button';
  bindMobileSafeTap(btnAddScene, () => {
    const title = inpSceneTitle.value.trim();
    const body = txtSceneBody.value.trim();
    if (!title && !body) return;
    mutateSelected((d) => {
      d.layer4_narrative.nuclearScenes.push({
        id: createId('scn'),
        type: selSceneType.value,
        title: title || '核场景',
        narrativeText: body,
        triggerKeywords: [],
      });
    }, false);
    inpSceneTitle.value = '';
    txtSceneBody.value = '';
  });

  narrCard.appendChild(el('label', 'pa-label', '叙事序列基调（救赎 / 污染）'));
  narrCard.appendChild(selTone);
  narrCard.appendChild(el('label', 'pa-label', '主题重心（能动性 / 联结性）'));
  narrCard.appendChild(selTheme);
  narrCard.appendChild(el('label', 'pa-label', '自传体推理'));
  narrCard.appendChild(txtAutoReason);
  narrCard.appendChild(scenesListBox);
  narrCard.appendChild(selSceneType);
  narrCard.appendChild(inpSceneTitle);
  narrCard.appendChild(txtSceneBody);
  narrCard.appendChild(btnAddScene);
  detailTabs.narr5p.body.appendChild(narrCard);

  const eco5pCard = el('div', 'pa-card');
  eco5pCard.appendChild(el('div', 'pa-section-title', '🌍 第 5 层 · Bronfenbrenner 生态与临床 5P 因果链'));
  const mkTxt = (label, ph, onChg) => {
    const f = el('div', 'pa-field');
    f.appendChild(el('label', 'pa-label', label));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
    inp.placeholder = ph;
    inp.addEventListener('change', () => onChg(inp.value));
    f.appendChild(inp);
    return { f, inp };
  };
  const fMicro = mkTxt('微系统（家庭/伴侣/同伴/职场）', '直接互动环境', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.ecology.microsystem = v.trim(); }, false),
  );
  const fMacro = mkTxt('宏系统（文化规范/阶层约束）', '社会文化背景', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.ecology.macrosystem = v.trim(); }, false),
  );
  const fPresenting = mkTxt('5P · 当前表现 (Presenting)', '当下最核心的行为模式或困扰', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.presenting = v.trim(); }, false),
  );
  const fPredisp = mkTxt('5P · 易感因素 (逗号分隔)', '早期气质/成长史/依恋背景', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.predisposing = splitList(v); }, false),
  );
  const fPrecip = mkTxt('5P · 诱发因素 (逗号分隔)', '近期具体触发事件或应激源', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.precipitating = splitList(v); }, false),
  );
  const fPerpet = mkTxt('5P · 维持因素 (逗号分隔)', '让循环持续存在的认知或防御', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.perpetuating = splitList(v); }, false),
  );
  const fProtect = mkTxt('5P · 保护因素 (逗号分隔)', '韧性、社会支持、成熟应对优势', (v) =>
    mutateSelected((d) => { d.layer5_ecology5p.fiveP.protective = splitList(v); }, false),
  );
  for (const x of [fMicro, fMacro, fPresenting, fPredisp, fPrecip, fPerpet, fProtect]) {
    eco5pCard.appendChild(x.f);
  }
  detailTabs.narr5p.body.appendChild(eco5pCard);

  // ==================== Tab 5：🔍 LOTS 多源交叉验证与脉搏日志 ====================
  const discCard = el('div', 'pa-card');
  discCard.appendChild(el('div', 'pa-section-title', '🪞 自他认知不对称（D = S − O 盲区与社交面具）'));
  const discListBox = el('div', 'pa-stack');
  discCard.appendChild(discListBox);
  detailTabs.lots.body.appendChild(discCard);

  const lotsAddCard = el('div', 'pa-card');
  lotsAddCard.appendChild(el('div', 'pa-section-title', '📝 录入 LOTS 证据记录（L生活 / O他评 / T实测 / S自述）'));
  const selLotsSource = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  for (const [k, label] of Object.entries(LOTS_SOURCES)) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = label;
    selLotsSource.appendChild(o);
  }
  const inpLotsConstruct = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsConstruct.placeholder = '评估构念（如：冷静度 / 依恋依赖 / 攻击性）';
  const inpLotsScore = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsScore.type = 'number';
  inpLotsScore.min = '0';
  inpLotsScore.max = '100';
  inpLotsScore.placeholder = '可选量化分 0~100（留空表示纯文字证据）';
  const inpLotsText = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
  inpLotsText.placeholder = '具体原话、可见行动或客观记录…';
  const btnAddLots = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '+ 写入 LOTS 证据并重算 S−O'));
  btnAddLots.type = 'button';
  bindMobileSafeTap(btnAddLots, () => {
    const construct = inpLotsConstruct.value.trim();
    const text = inpLotsText.value.trim();
    if (!construct && !text) return;
    const rawScore = inpLotsScore.value.trim();
    mutateSelected((d) => {
      d.lots.records.push({
        id: createId('lots'),
        source: selLotsSource.value,
        reporter: selLotsSource.value === 'S' ? d.characterName : '观察者/系统',
        construct: construct || '情绪表现',
        score: rawScore === '' ? null : round1(clamp(Number(rawScore), 0, 100, 50)),
        text,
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
  histHead.appendChild(el('span', 'pa-section-title', '📈 每轮对话心理演化脉搏'));
  const btnEvalNow = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚡ 按最近对话评估一次'));
  btnEvalNow.type = 'button';
  btnEvalNow.style.minHeight = '28px';
  btnEvalNow.style.fontSize = '11px';
  bindMobileSafeTap(btnEvalNow, async () => {
    btnEvalNow.disabled = true;
    try {
      await controller.runPostTurnEvaluation();
      await refreshModal();
    } finally {
      btnEvalNow.disabled = false;
    }
  });
  histHead.appendChild(btnEvalNow);
  const histListBox = el('div', 'pa-stack');
  histCard.appendChild(histHead);
  histCard.appendChild(histListBox);
  detailTabs.lots.body.appendChild(histCard);

  // ==================== 视图 C：全局开关与主力 API 设置 ====================
  const setBackBar = el('div', 'pa-back-bar');
  const btnBackFromSet = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '← 返回角色列表'));
  btnBackFromSet.type = 'button';
  btnBackFromSet.style.minHeight = '32px';
  setBackBar.appendChild(btnBackFromSet);
  setBackBar.appendChild(el('span', 'pa-slider-name', '⚙️ 全局开关与主力 API'));
  viewSettings.appendChild(setBackBar);

  const apiSetCard = el('div', 'pa-card');
  const fBaseUrl = mkTxt('Base URL（末尾含 /v1）', 'https://api.openai.com/v1', () => {});
  const fApiKey = mkTxt('API Key', 'sk-...', () => {});
  fApiKey.inp.type = 'password';
  const btnFetchModels = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🔍 自动索引可用模型列表 (/models)')
  );
  btnFetchModels.type = 'button';
  const apiProbeBanner = el('div', 'pa-status-banner pa-hidden', '');
  const selModels = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selModels.appendChild(el('option', '', '-- 点击上方按钮自动拉取模型 --'));
  const fModelName = mkTxt('当前使用模型名称', 'gemini-2.5-flash / deepseek-chat', () => {});
  const apiBtns = el('div', 'pa-btn-grid');
  const btnSaveApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '💾 保存配置'));
  btnSaveApi.type = 'button';
  const btnTestApi = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚡ 测试连通性'));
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

  const saveApiFromModal = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.api.baseUrl = fBaseUrl.inp.value.trim();
    next.api.apiKey = fApiKey.inp.value.trim();
    next.api.model = fModelName.inp.value.trim();
    await controller.updateSettings(next);
  };
  bindMobileSafeTap(btnSaveApi, async () => {
    await saveApiFromModal();
    apiProbeBanner.className = 'pa-status-banner pa-status-ok';
    apiProbeBanner.textContent = '主力 API 配置已保存生效';
  });
  bindMobileSafeTap(btnFetchModels, async () => {
    await saveApiFromModal();
    btnFetchModels.disabled = true;
    apiProbeBanner.className = 'pa-status-banner';
    apiProbeBanner.textContent = '正在请求 /models 索引可用模型…';
    try {
      const r = await controller.indexApiModels();
      apiProbeBanner.className = `pa-status-banner ${r.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      apiProbeBanner.textContent = r.message;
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
    } finally {
      btnFetchModels.disabled = false;
    }
  });
  selModels.addEventListener('change', async () => {
    if (!selModels.value) return;
    fModelName.inp.value = selModels.value;
    await saveApiFromModal();
  });
  bindMobileSafeTap(btnTestApi, async () => {
    await saveApiFromModal();
    btnTestApi.disabled = true;
    apiProbeBanner.className = 'pa-status-banner';
    apiProbeBanner.textContent = '正在测试连接…';
    try {
      const r = await controller.probeApiConnection();
      apiProbeBanner.className = `pa-status-banner ${r.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      apiProbeBanner.textContent = r.message;
    } finally {
      btnTestApi.disabled = false;
    }
  });

  // ==================== 详情页渲染函数 ====================
  const renderDetail = () => {
    if (!draftProfile) return;
    const p = draftProfile;
    detailTitle.textContent = `🧠 ${p.characterName}`;

    const preview = buildLivePreview(p);
    clear(previewLinesBox);
    for (const line of preview.previewLines) {
      previewLinesBox.appendChild(el('div', 'pa-preview-line', line));
    }
    rawPromptPre.textContent = preview.promptPreview;

    const locks = p.manualLocks || { characterLocked: false, lockedPaths: [] };
    const lockSet = new Set(locks.lockedPaths || []);
    const allLocked = locks.characterLocked === true;
    chkCharLock.checked = allLocked;

    for (const k of LIVE_STATE_KEYS) {
      liveSliders[k].sync(p.layer3_adaptations.state[k], allLocked || lockSet.has(`state.${k}`));
    }
    for (const k of SDT_KEYS) {
      sdtSliders[k].sync(p.layer3_adaptations.state.sdt[k], allLocked || lockSet.has(`state.sdt.${k}`));
    }
    sliderFriction.sync(p.layer5_ecology5p.sceneFriction, allLocked || lockSet.has('layer5.sceneFriction'));
    sliderSupport.sync(p.layer5_ecology5p.availableSupport, allLocked || lockSet.has('layer5.availableSupport'));

    for (const k of TEMPERAMENT_KEYS) {
      tempSliders[k].sync(p.layer1_temperament[k], allLocked || lockSet.has(`layer1.${k}`));
    }
    if (document.activeElement !== txtStimulusNotes) txtStimulusNotes.value = p.layer1_temperament.stimulusNotes || '';

    for (const k of HEXACO_KEYS) {
      hexSliders[k].sync(p.layer2_traits.hexaco[k], allLocked || lockSet.has(`layer2.${k}`));
    }
    for (const [fk, inp] of Object.entries(facetInputs)) {
      if (document.activeElement !== inp) {
        const fv = p.layer2_traits.facets[fk];
        inp.value = fv === null || fv === undefined ? '' : fmtScore(fv);
      }
    }
    if (document.activeElement !== txtTraitNotes) txtTraitNotes.value = p.layer2_traits.traitExpressionNotes || '';

    slAttAnx.sync(p.layer3_adaptations.attachment.anxiety, false);
    slAttAvd.sync(p.layer3_adaptations.attachment.avoidance, false);
    slIpcAgency.sync(p.layer3_adaptations.ipc.agency, false);
    slIpcComm.sync(p.layer3_adaptations.ipc.communion, false);
    slSchOpen.sync(p.layer3_adaptations.schwartz.opennessVsConservation, false);
    slSchTrans.sync(p.layer3_adaptations.schwartz.transcendenceVsEnhancement, false);
    if (document.activeElement !== inpPriorityVals) {
      inpPriorityVals.value = (p.layer3_adaptations.schwartz.priorityValues || []).join(', ');
    }
    if (document.activeElement !== inpMotiveGap) {
      inpMotiveGap.value = p.layer3_adaptations.implicitMotives.explicitVsImplicitGap || '';
    }
    selGross.value = p.layer3_adaptations.grossRegulation.preferredStage;
    selVaillant.value = p.layer3_adaptations.vaillantDefenses.primaryLevel;
    if (document.activeElement !== inpVaillantMechs) {
      inpVaillantMechs.value = (p.layer3_adaptations.vaillantDefenses.mechanisms || []).join(', ');
    }

    // CAPS 列表
    clear(capsListBox);
    if (p.layer3_adaptations.capsRules.length === 0) {
      capsListBox.appendChild(el('div', 'pa-muted', '暂无 CAPS 条件规则（可在下方添加或通过世界书自动抽取）'));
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
        bindMobileSafeTap(del, () => {
          mutateSelected((d) => {
            d.layer3_adaptations.capsRules = d.layer3_adaptations.capsRules.filter((x) => x.id !== r.id);
          }, false);
        });
        top.appendChild(del);
        item.appendChild(top);
        item.appendChild(el('div', 'pa-muted', `Then: ${r.thenBehaviorText}`));
        capsListBox.appendChild(item);
      }
    }

    // Young 图式列表
    clear(schemaListBox);
    if (p.layer3_adaptations.schemas.length === 0) {
      schemaListBox.appendChild(el('div', 'pa-muted', '暂无核心图式记录'));
    } else {
      for (const s of p.layer3_adaptations.schemas) {
        const item = el('div', 'pa-item-card');
        const top = el('div', 'pa-row-between');
        top.appendChild(el('span', 'pa-badge pa-badge-warn', `${s.schemaType} · 激活 ${fmtScore(s.activation)}`));
        const del = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-danger', '删'));
        del.type = 'button';
        del.style.minHeight = '24px';
        del.style.padding = '1px 7px';
        del.style.fontSize = '11px';
        bindMobileSafeTap(del, () => {
          mutateSelected((d) => {
            d.layer3_adaptations.schemas = d.layer3_adaptations.schemas.filter((x) => x.id !== s.id);
          }, false);
        });
        top.appendChild(del);
        item.appendChild(top);
        item.appendChild(el('div', 'pa-muted', s.coreBeliefText));
        schemaListBox.appendChild(item);
      }
    }

    // 第 4 层叙事与第 5 层 5P
    selTone.value = p.layer4_narrative.sequenceTone;
    selTheme.value = p.layer4_narrative.themeFocus;
    if (document.activeElement !== txtAutoReason) {
      txtAutoReason.value = p.layer4_narrative.autobiographicalReasoning || '';
    }
    clear(scenesListBox);
    if (p.layer4_narrative.nuclearScenes.length === 0) {
      scenesListBox.appendChild(el('div', 'pa-muted', '暂无核场景（可添加高峰/低谷/转折点故事）'));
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
        bindMobileSafeTap(del, () => {
          mutateSelected((d) => {
            d.layer4_narrative.nuclearScenes = d.layer4_narrative.nuclearScenes.filter((x) => x.id !== sc.id);
          }, false);
        });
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

    // LOTS 偏差与证据
    clear(discListBox);
    const discs = p.lots.discrepancies || [];
    if (discs.length === 0) {
      discListBox.appendChild(el('div', 'pa-muted', '暂无可配对的 S 与 O 量化差值（同时录入同一构念的 S-data 与 O-data 后自动计算 D = S − O）'));
    } else {
      for (const d of discs) {
        const item = el('div', 'pa-item-card');
        const deltaStr = d.deltaSO === null ? '缺配对 (null)' : `${d.deltaSO > 0 ? '+' : ''}${fmtScore(d.deltaSO)}`;
        const isBig = d.deltaSO !== null && Math.abs(d.deltaSO) >= 20;
        item.appendChild(
          el('span', `pa-badge ${isBig ? 'pa-badge-alert' : 'pa-badge-ok'}`, `${d.construct} · D(S−O) = ${deltaStr}`),
        );
        if (d.maskNote) item.appendChild(el('div', 'pa-muted', d.maskNote));
        discListBox.appendChild(item);
      }
    }

    clear(lotsListBox);
    const recs = (p.lots.records || []).slice().reverse();
    if (recs.length === 0) {
      lotsListBox.appendChild(el('div', 'pa-muted', '暂无 LOTS 证据记录'));
    } else {
      for (const r of recs.slice(0, 12)) {
        const item = el('div', 'pa-item-card');
        item.appendChild(
          el('div', 'pa-muted', `[${r.source}-data] ${r.construct}${r.score !== null ? ` (${fmtScore(r.score)}分)` : ''} · ${r.reporter}`),
        );
        if (r.text) item.appendChild(el('div', '', r.text));
        lotsListBox.appendChild(item);
      }
    }

    clear(histListBox);
    const hist = (p.history || []).slice().reverse();
    if (hist.length === 0) {
      histListBox.appendChild(el('div', 'pa-muted', '暂无对话演化记录'));
    } else {
      for (const h of hist.slice(0, 10)) {
        const item = el('div', 'pa-item-card');
        item.appendChild(el('div', 'pa-muted', `[${h.source}] ${h.summary || '心理状态演化'}`));
        if (h.cues?.length) item.appendChild(el('div', 'pa-muted', `线索：${h.cues.join('、')}`));
        histListBox.appendChild(item);
      }
    }
  };

  // ==================== 整体弹窗刷新 ====================
  const ensureWandEntry = () => {
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !menu.querySelector('.pa-wand-entry')) {
      const item = el('div', 'list-group-item flex-container flexGap5 pa-wand-entry');
      item.style.cursor = 'pointer';
      item.style.touchAction = 'manipulation';
      item.appendChild(el('span', '', '🧠'));
      item.appendChild(el('span', '', 'PsycheAtlas 心象图谱'));
      bindMobileSafeTap(item, () => {
        if (typeof externalOpenAndResetFn === 'function') externalOpenAndResetFn();
      });
      menu.appendChild(item);
    }
  };
  ensureWandEntry();

  const refreshModal = async () => {
    ensureWandEntry();
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);
    applyFabPos(posRight, posBottom, settings.showFloatingHud !== false);

    fabText.textContent = snap.activeProfile ? `🧠 ${snap.activeProfile.characterName}` : '🧠 心象图谱';
    statusBanner.textContent = snap.statusMessage || '心象图谱已就绪';
    statusBanner.classList.toggle('pa-status-err', Boolean(snap.lastError));

    if (!isOpen) return;

    if (document.activeElement !== fBaseUrl.inp) fBaseUrl.inp.value = settings.api.baseUrl || '';
    if (document.activeElement !== fApiKey.inp) fApiKey.inp.value = settings.api.apiKey || '';
    if (document.activeElement !== fModelName.inp) fModelName.inp.value = settings.api.model || '';

    const allChars = await controller.getAllCharacters();
    rosterTitle.textContent = `📋 已录入角色名录 (${allChars.length})`;

    const detected = snap.detectedIdentity;
    const alreadyIn = detected && allChars.some((c) => c.characterKey === detected.characterKey);
    if (detected && !alreadyIn) {
      quickEnrollBox.classList.remove('pa-hidden');
      quickEnrollBtn.textContent = `✨ 一键录入当前聊天角色「${detected.characterName}」（读取世界书抽取五层画像）`;
    } else {
      quickEnrollBox.classList.add('pa-hidden');
    }

    if (allChars.length === 0) {
      emptyRosterBox.classList.remove('pa-hidden');
      rosterListBox.classList.add('pa-hidden');
      clear(rosterListBox);
      if (currentView === 'detail') {
        selectedCharKey = null;
        draftProfile = null;
        setView('roster');
      }
      return;
    }

    emptyRosterBox.classList.add('pa-hidden');
    rosterListBox.classList.remove('pa-hidden');
    clear(rosterListBox);

    for (const c of allChars) {
      const isCur = snap.activeCharacterKey === c.characterKey || detected?.characterKey === c.characterKey;
      const card = el('div', 'pa-roster-card');
      const left = el('div', 'pa-stack');
      left.style.gap = '4px';
      const nameRow = el('div', 'pa-roster-name', `🧠 ${c.characterName}`);
      if (isCur) nameRow.appendChild(el('span', 'pa-badge pa-badge-ok', '当前对话'));
      if (c.manualLocks?.characterLocked) nameRow.appendChild(el('span', 'pa-badge pa-badge-warn', '🔒纯手动'));
      left.appendChild(nameRow);
      left.appendChild(
        el(
          'div',
          'pa-muted',
          `效价 ${fmtScore(c.layer3_adaptations.state.valence)} · 张力 ${fmtScore(c.layer3_adaptations.state.tension)} · CAPS ${c.layer3_adaptations.capsRules.length}条 · LOTS ${c.lots.records.length}条`,
        ),
      );
      card.appendChild(left);
      card.appendChild(el('span', 'pa-roster-enter', '点进查看五层画像 →'));
      bindMobileSafeTap(card, () => {
        selectedCharKey = c.characterKey;
        draftProfile = normalizeCharacterProfile(c);
        setView('detail');
        renderDetail();
      });
      rosterListBox.appendChild(card);
    }

    if (currentView === 'detail') {
      const found = allChars.find((c) => c.characterKey === selectedCharKey);
      if (!found) {
        selectedCharKey = null;
        draftProfile = null;
        setView('roster');
      } else {
        draftProfile = normalizeCharacterProfile(found);
        renderDetail();
      }
    }
  };

  // ==================== 拖拽手柄与开关事件 ====================
  const startGripDrag = (sx, sy, moveEv, endEv, getPt) => {
    const rect = fabHost.getBoundingClientRect();
    const origR = Math.max(6, window.innerWidth - rect.right);
    const origB = Math.max(64, window.innerHeight - rect.bottom);
    let moved = false;
    const onMove = (ev) => {
      const pt = getPt(ev);
      if (!pt) return;
      if (Math.hypot(pt.x - sx, pt.y - sy) > 14) moved = true;
      if (!moved) return;
      if (ev.cancelable) ev.preventDefault();
      posRight = Math.round(clamp(origR - (pt.x - sx), 6, Math.max(6, window.innerWidth - 130), 12));
      posBottom = Math.round(clamp(origB - (pt.y - sy), 60, Math.max(60, window.innerHeight - 75), 104));
      applyFabPos(posRight, posBottom, true);
    };
    const onEnd = () => {
      window.removeEventListener(moveEv, onMove);
      window.removeEventListener(endEv, onEnd);
      if (moved) {
        try {
          localStorage.setItem('pa_hud_pos_v1', JSON.stringify({ right: posRight, bottom: posBottom }));
        } catch {
          // ignore
        }
      } else {
        toggleOpen();
      }
    };
    window.addEventListener(moveEv, onMove, { passive: false });
    window.addEventListener(endEv, onEnd);
  };

  fabGrip.addEventListener(
    'touchstart',
    (e) => {
      const t = e.touches?.[0];
      if (!t) return;
      e.stopPropagation();
      startGripDrag(t.clientX, t.clientY, 'touchmove', 'touchend', (ev) => {
        const touch = /** @type {TouchEvent} */ (ev).touches?.[0];
        return touch ? { x: touch.clientX, y: touch.clientY } : null;
      });
    },
    { passive: true },
  );
  fabGrip.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    startGripDrag(e.clientX, e.clientY, 'mousemove', 'mouseup', (ev) => ({
      x: /** @type {MouseEvent} */ (ev).clientX,
      y: /** @type {MouseEvent} */ (ev).clientY,
    }));
  });

  const openToRoster = async () => {
    isOpen = true;
    selectedCharKey = null;
    draftProfile = null;
    setView('roster');
    setModalOpen(true);
    await controller.syncActiveCharacter({ enrollIfMissing: false });
    await refreshModal();
  };

  const toggleOpen = async () => {
    if (isOpen) {
      isOpen = false;
      setModalOpen(false);
      return;
    }
    await openToRoster();
  };

  externalOpenAndResetFn = async () => {
    posRight = 12;
    posBottom = 104;
    try {
      localStorage.removeItem('pa_hud_pos_v1');
    } catch {
      // ignore
    }
    applyFabPos(posRight, posBottom, true);
    await openToRoster();
  };

  bindMobileSafeTap(fabOpenBtn, () => toggleOpen());
  bindMobileSafeTap(btnClose, () => {
    isOpen = false;
    setModalOpen(false);
  });
  bindMobileSafeTap(btnBackRoster, () => {
    selectedCharKey = null;
    draftProfile = null;
    setView('roster');
    refreshModal();
  });
  bindMobileSafeTap(btnGoSettings, () => {
    setView(currentView === 'settings' ? 'roster' : 'settings');
    refreshModal();
  });
  bindMobileSafeTap(btnBackFromSet, () => {
    setView('roster');
    refreshModal();
  });

  bindMobileSafeTap(btnToggleEnroll, () => {
    const hidden = enrollBox.classList.toggle('pa-hidden');
    if (!hidden) {
      clear(enrollSelect);
      enrollSelect.appendChild(el('option', '', '-- 可选：从酒馆角色卡列表选择 --'));
      for (const c of controller.getKnownSTCharacters()) {
        const o = document.createElement('option');
        o.value = c.characterKey;
        o.dataset.name = c.characterName;
        o.textContent = `${c.characterName} (${c.characterId})`;
        enrollSelect.appendChild(o);
      }
    }
  });
  enrollSelect.addEventListener('change', () => {
    const opt = enrollSelect.selectedOptions?.[0];
    if (opt && opt.dataset.name) enrollInput.value = opt.dataset.name;
  });
  bindMobileSafeTap(btnCancelEnroll, () => enrollBox.classList.add('pa-hidden'));
  bindMobileSafeTap(btnConfirmEnroll, async () => {
    const name = enrollInput.value.trim();
    const key = enrollSelect.value || name;
    if (!name && !key) return;
    btnConfirmEnroll.disabled = true;
    try {
      await controller.ensureCharacterProfile(key, name || key, {
        readWorldInfo: Boolean(chkEnrollLore.checked),
      });
      enrollInput.value = '';
      enrollBox.classList.add('pa-hidden');
      setView('roster');
      await refreshModal();
    } finally {
      btnConfirmEnroll.disabled = false;
    }
  });
  bindMobileSafeTap(quickEnrollBtn, async () => {
    quickEnrollBtn.disabled = true;
    try {
      await controller.enrollCurrentCharacter({ readWorldInfo: true });
      setView('roster');
      await refreshModal();
    } finally {
      quickEnrollBtn.disabled = false;
    }
  });
  bindMobileSafeTap(btnRemoveChar, async () => {
    if (!selectedCharKey) return;
    await controller.deleteCharacterProfile(selectedCharKey);
    selectedCharKey = null;
    draftProfile = null;
    setView('roster');
    await refreshModal();
  });

  chkCharLock.addEventListener('change', async () => {
    if (!selectedCharKey) return;
    await controller.toggleCharacterManualLock(selectedCharKey, Boolean(chkCharLock.checked));
    await refreshModal();
  });
  bindMobileSafeTap(btnInjectNow, async () => {
    if (!selectedCharKey) return;
    await controller.applyManualInjectionNow(selectedCharKey);
    await refreshModal();
  });
  bindMobileSafeTap(btnUnlockAll, async () => {
    if (!selectedCharKey) return;
    await controller.unlockAllLocks(selectedCharKey);
    await refreshModal();
  });

  controller.subscribe(() => refreshModal());
  refreshModal();
  return true;
}
