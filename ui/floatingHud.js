/**
 * @fileoverview HumanPulse（心脉）v1.2.0 移动端防吞点击全屏弹窗 + 「初始空白名录 → 录入角色 → 点进角色才看属性」两级调音台。
 *
 * 核心移动端与交互保证：
 * 1. 悬浮胶囊与弹窗彻底解耦挂载于 `document.body`：
 *    - 胶囊左侧 `⠿` 专职拖拽，右侧主按钮为原生 `<button type="button">`（`touch-action: manipulation` + `touchend`/`click` 双通道防吞点击），手机端轻点 100% 秒开弹窗；
 *    - 弹窗采用独立全屏居中遮罩（`z-index: 2147483646`），自动校准 `body` transform/filter 偏移，内部原生顺滑竖向触控滚动（`-webkit-overflow-scrolling: touch`）。
 * 2. 严格两级角色名录架构：
 *    - 初始界面完全空白（无预置假角色、不堆砌任何属性滑块）；
 *    - 录入新角色后生成独立角色卡片，**唯有点击进入该角色卡片**，才展开该角色的 12 维情绪属性、手动微调、单项锁定与 7 维性格基底。
 */

import {
  AFFECT_KEYS,
  AFFECT_SPECS,
  TRAIT_KEYS,
  TRAIT_SPECS,
  clamp,
  normalizeCharacterState,
  normalizeSettings,
  round1,
} from '../core/schema.js';
import {
  computeDominantEmotion,
  computeInhibition,
  getAffectZone,
  getZoneLabel,
} from '../core/affectEngine.js';
import { buildLivePreviewSummary } from '../core/expressionDirector.js';

const STAGE_NAMES = Object.freeze({
  stranger: '陌生期',
  acquaintance: '熟人期',
  ambiguous: '暧昧期',
  intimate: '亲密期',
});

const AFFECT_GROUPS = Object.freeze([
  {
    title: '☀️ 核心瞬时情绪层（Core Affect）',
    keys: ['valence', 'arousal', 'energy'],
  },
  {
    title: '💜 依恋与分离思念层（Attachment & Longing）',
    keys: ['longing', 'intimacy', 'trust', 'jealousy'],
  },
  {
    title: '🌸 社会评价与表达防线层（Social & Display Gate）',
    keys: ['anger', 'grievance', 'shame', 'vulnerability', 'inhibition'],
  },
]);

const BASELINE_SPECS = Object.freeze([
  { key: 'valence', label: '稳态基准·愉悦度 (-60~60)', min: -60, max: 60 },
  { key: 'arousal', label: '稳态基准·唤醒度 (5~70)', min: 5, max: 70 },
  { key: 'energy', label: '稳态基准·精力 (30~100)', min: 30, max: 100 },
  { key: 'trust', label: '稳态基准·信任度 (10~95)', min: 10, max: 95 },
  { key: 'vulnerability', label: '稳态基准·脆弱度 (5~65)', min: 5, max: 65 },
]);

/** @type {(() => Promise<void>) | null} */
let externalOpenAndResetFn = null;

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

function clear(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function fmtScore(n) {
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(1)) : '0';
}

/**
 * 绑定移动端 100% 不丢点击的触控+鼠标处理器（防止酒馆外层手势拦截合成 click，同时 320ms 去重防连跳）。
 * @param {HTMLElement} target
 * @param {(ev: Event) => void} handler
 */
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

/**
 * 供外部设置抽屉或魔法棒菜单强制复位悬浮按钮并立即弹出角色名录弹窗。
 */
export async function forceOpenAndResetFloatingHud() {
  if (typeof externalOpenAndResetFn === 'function') {
    await externalOpenAndResetFn();
  }
}

/**
 * 幂等挂载 HumanPulse 悬浮流光胶囊与全屏居中两级角色弹窗。
 * @param {Record<string, any>} controller
 */
export function mountFloatingHud(controller) {
  if (typeof document === 'undefined' || !document.body || !controller) return false;
  if (document.getElementById('hp-fab-host')) return true;

  // ==================== 1. 分离式悬浮胶囊（直接挂载于 document.body） ====================
  const fabHost = el('div', 'hp-hud-root');
  fabHost.id = 'hp-fab-host';
  let posRight = 12;
  let posBottom = 104;

  const applyFabPos = (rightPx, bottomPx, visible = true) => {
    let offsetRight = Math.round(rightPx);
    let offsetBottom = Math.round(bottomPx);
    // 校准部分酒馆主题在 body 上加 transform/filter 导致的坐标偏移
    if (typeof window !== 'undefined' && document.body) {
      try {
        const cs = window.getComputedStyle(document.body);
        const hasTrap =
          (cs.transform && cs.transform !== 'none') ||
          (cs.filter && cs.filter !== 'none') ||
          (cs.backdropFilter && cs.backdropFilter !== 'none');
        if (hasTrap) {
          const br = document.body.getBoundingClientRect();
          offsetRight = Math.round(rightPx - (window.innerWidth - br.right));
          offsetBottom = Math.round(bottomPx - (window.innerHeight - br.bottom));
        }
      } catch {
        // ignore
      }
    }
    fabHost.style.cssText =
      `position:fixed !important;right:${offsetRight}px !important;bottom:${offsetBottom}px !important;` +
      'top:auto !important;left:auto !important;width:auto !important;height:auto !important;' +
      'z-index:2147483640 !important;box-sizing:border-box !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;transform:none !important;' +
      `display:${visible ? 'block' : 'none'} !important;`;
  };

  try {
    const rawPos = typeof localStorage !== 'undefined' ? localStorage.getItem('hp_hud_pos_v2') : null;
    if (rawPos && typeof window !== 'undefined' && window.innerWidth > 120 && window.innerHeight > 160) {
      const p = JSON.parse(rawPos);
      if (p && Number.isFinite(p.right) && Number.isFinite(p.bottom)) {
        posRight = clamp(p.right, 6, Math.max(6, window.innerWidth - 140), 12);
        posBottom = clamp(p.bottom, 64, Math.max(64, window.innerHeight - 80), 104);
      }
    }
  } catch {
    // ignore
  }
  applyFabPos(posRight, posBottom, true);

  const fabShell = el('div', 'hp-fab-shell');
  const styleFabShell = (accentColor = '#a78bfa', isExtreme = false) => {
    fabShell.classList.toggle('hp-hud-fab-extreme', isExtreme);
    fabShell.style.cssText =
      'display:inline-flex !important;align-items:stretch !important;max-width:calc(100vw - 20px) !important;' +
      `border-radius:999px !important;border:1.5px solid ${accentColor} !important;` +
      'background:linear-gradient(135deg,rgba(15,23,42,0.96),rgba(30,27,75,0.95)) !important;' +
      `box-shadow:0 8px 24px rgba(0,0,0,0.68),0 0 14px ${accentColor}55 !important;` +
      'backdrop-filter:blur(12px) !important;overflow:hidden !important;pointer-events:auto !important;';
  };
  styleFabShell('#a78bfa', false);

  // 左侧独立拖拽手柄 `⠿`（与主点击按钮物理分离，彻底杜绝手机端点击被拖拽吞掉）
  const fabGrip = el('span', 'hp-fab-grip', '⠿');
  fabGrip.title = '按住此手柄拖动悬浮球位置';

  // 右侧原生 <button> 开启按钮（纯点击零拖拽拦截，100% 手机秒开）
  const fabOpenBtn = /** @type {HTMLButtonElement} */ (el('button', 'hp-fab-open'));
  fabOpenBtn.type = 'button';
  fabOpenBtn.setAttribute('aria-label', '打开 HumanPulse 心脉角色面板');

  const fabOrb = el('span', '');
  fabOrb.style.cssText =
    'width:9px !important;height:9px !important;border-radius:50% !important;background:#a78bfa !important;flex-shrink:0 !important;display:inline-block !important;box-shadow:0 0 8px #a78bfa !important;';
  const fabText = el('span', '', '💓 心脉面板');
  fabText.style.cssText = 'color:#f8fafc !important;font-size:12px !important;font-weight:700 !important;';
  fabOpenBtn.appendChild(fabOrb);
  fabOpenBtn.appendChild(fabText);

  fabShell.appendChild(fabGrip);
  fabShell.appendChild(fabOpenBtn);
  fabHost.appendChild(fabShell);
  document.body.appendChild(fabHost);

  // ==================== 2. 独立全屏居中弹窗遮罩（直接挂载于 document.body 末尾） ====================
  const modalBackdrop = el('div', 'hp-hud-root hp-hidden');
  modalBackdrop.id = 'hp-modal-backdrop';

  const modalDialog = el('div', 'hp-modal-dialog');
  modalDialog.style.cssText =
    'width:min(430px,calc(100vw - 20px)) !important;max-height:min(86vh,700px) !important;' +
    'display:flex !important;flex-direction:column !important;gap:10px !important;padding:14px !important;' +
    'border-radius:18px !important;border:1px solid rgba(167,139,250,0.5) !important;' +
    'background:linear-gradient(165deg,rgba(11,15,29,0.98),rgba(23,20,52,0.98)) !important;' +
    'color:#e2e8f0 !important;box-shadow:0 22px 56px rgba(0,0,0,0.85),0 0 28px rgba(139,92,246,0.24) !important;' +
    'box-sizing:border-box !important;overflow:hidden !important;pointer-events:auto !important;';

  const setModalOpen = (open) => {
    modalBackdrop.classList.toggle('hp-hidden', !open);
    if (open && document.body && modalBackdrop.parentElement !== document.body) {
      document.body.appendChild(modalBackdrop);
    } else if (open && document.body && document.body.lastElementChild !== modalBackdrop) {
      // 确保弹窗永远位于 body 最顶层，不被酒馆后打开的顶栏抽屉遮挡
      document.body.appendChild(modalBackdrop);
    }
    let topPx = 0;
    let leftPx = 0;
    let vpW = '100vw';
    let vpH = '100dvh';
    if (open && typeof window !== 'undefined' && document.body) {
      try {
        const cs = window.getComputedStyle(document.body);
        const hasTrap =
          (cs.transform && cs.transform !== 'none') ||
          (cs.filter && cs.filter !== 'none') ||
          (cs.backdropFilter && cs.backdropFilter !== 'none');
        if (hasTrap) {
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
      'z-index:2147483646 !important;background:rgba(2,6,23,0.74) !important;' +
      'backdrop-filter:blur(5px) !important;padding:10px !important;box-sizing:border-box !important;' +
      'align-items:center !important;justify-content:center !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;' +
      `display:${open ? 'flex' : 'none'} !important;`;
  };
  setModalOpen(false);
  modalBackdrop.appendChild(modalDialog);
  document.body.appendChild(modalBackdrop);

  // 点击半透明背景空白处关闭弹窗（不拦截内部点击）
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) {
      isOpen = false;
      setModalOpen(false);
    }
  });

  // ==================== 弹窗固定顶栏 ====================
  const header = el('div', 'hp-hud-header');
  const brand = el('div', 'hp-brand-wrap');
  brand.appendChild(el('span', 'hp-brand-title', '💓 HumanPulse 心脉'));
  brand.appendChild(el('span', 'hp-ver-pill', 'v1.2.0'));
  const headerRight = el('div', 'hp-btn-row');
  const btnGoSettings = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '⚙️ API设置'));
  btnGoSettings.type = 'button';
  btnGoSettings.style.minHeight = '32px';
  btnGoSettings.style.padding = '3px 10px';
  btnGoSettings.style.fontSize = '11px';
  const btnClose = /** @type {HTMLButtonElement} */ (el('button', 'hp-icon-btn', '×'));
  btnClose.type = 'button';
  btnClose.title = '关闭弹窗';
  headerRight.appendChild(btnGoSettings);
  headerRight.appendChild(btnClose);
  header.appendChild(brand);
  header.appendChild(headerRight);
  modalDialog.appendChild(header);

  const statusBanner = el('div', 'hp-status-banner', '心脉引擎已就绪');
  modalDialog.appendChild(statusBanner);

  // 内部竖向滚动容器（含 3 个互斥主视图：1. 角色列表主页[默认空白] / 2. 角色专属属性页[点进角色才可见] / 3. API与全局设置页）
  const scrollWrap = el('div', 'hp-modal-scroll');
  modalDialog.appendChild(scrollWrap);

  const viewRoster = el('div', 'hp-drawer-body');
  const viewDetail = el('div', 'hp-drawer-body hp-hidden');
  const viewSettings = el('div', 'hp-drawer-body hp-hidden');
  scrollWrap.appendChild(viewRoster);
  scrollWrap.appendChild(viewDetail);
  scrollWrap.appendChild(viewSettings);

  // ==================== 主视图 A：角色名录主页（初始完全空白，不展示任何属性滑块） ====================
  const rosterTopRow = el('div', 'hp-row-between');
  const rosterCountTitle = el('span', 'hp-section-title', '📋 已录入角色档案');
  const btnToggleEnrollForm = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-primary', '➕ 录入新角色'));
  btnToggleEnrollForm.type = 'button';
  btnToggleEnrollForm.style.minHeight = '32px';
  btnToggleEnrollForm.style.padding = '4px 11px';
  rosterTopRow.appendChild(rosterCountTitle);
  rosterTopRow.appendChild(btnToggleEnrollForm);
  viewRoster.appendChild(rosterTopRow);

  // 手动/角色库录入折叠面板
  const enrollBox = el('div', 'hp-card hp-hidden');
  enrollBox.appendChild(el('div', 'hp-section-title', '➕ 录入新角色到面板'));
  const enrollSelect = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  const enrollInput = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
  enrollInput.type = 'text';
  enrollInput.placeholder = '输入角色名字（如：美咲 / 素秋 / 学姐）';
  const enrollReadLoreWrap = el('label', 'hp-switch');
  const chkEnrollReadLore = /** @type {HTMLInputElement} */ (el('input'));
  chkEnrollReadLore.type = 'checkbox';
  chkEnrollReadLore.checked = true;
  enrollReadLoreWrap.appendChild(chkEnrollReadLore);
  enrollReadLoreWrap.appendChild(el('span', '', '同时读取角色卡与世界书自动完善性格基底'));
  const enrollBtns = el('div', 'hp-btn-grid');
  const btnConfirmEnroll = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-primary', '✅ 确认录入角色'));
  btnConfirmEnroll.type = 'button';
  const btnCancelEnroll = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '取消'));
  btnCancelEnroll.type = 'button';
  enrollBtns.appendChild(btnConfirmEnroll);
  enrollBtns.appendChild(btnCancelEnroll);
  enrollBox.appendChild(el('div', 'hp-label', '从酒馆角色库点选，或直接在下方输入名字：'));
  enrollBox.appendChild(enrollSelect);
  enrollBox.appendChild(enrollInput);
  enrollBox.appendChild(enrollReadLoreWrap);
  enrollBox.appendChild(enrollBtns);
  viewRoster.appendChild(enrollBox);

  // 一键录入当前正在聊天的未录入角色快捷提示卡
  const quickEnrollCurrentBox = el('div', 'hp-card hp-hidden');
  const quickEnrollCurrentBtn = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary hp-btn-full', '✨ 一键录入当前聊天角色')
  );
  quickEnrollCurrentBtn.type = 'button';
  quickEnrollCurrentBox.appendChild(quickEnrollCurrentBtn);
  viewRoster.appendChild(quickEnrollCurrentBox);

  // 空状态占位框（0 个角色时显示，完全不出现任何属性条）
  const emptyRosterBox = el('div', 'hp-empty-roster');
  emptyRosterBox.appendChild(el('div', 'hp-empty-icon', '📭'));
  emptyRosterBox.appendChild(el('div', 'hp-empty-title', '当前尚未录入任何角色'));
  emptyRosterBox.appendChild(
    el(
      'div',
      'hp-muted',
      '初始面板为空。请点击上方「➕ 录入新角色」（或开启自动建档后与新角色对话），录入后点击角色卡片即可进入查看和手动调节该角色的全部属性。',
    ),
  );
  viewRoster.appendChild(emptyRosterBox);

  // 已录入角色卡片容器
  const rosterListBox = el('div', 'hp-roster-list hp-hidden');
  viewRoster.appendChild(rosterListBox);

  // ==================== 主视图 B：单个角色专属属性详情页（唯有点击角色卡片后才进入） ====================
  const detailBackBar = el('div', 'hp-back-bar');
  const btnBackToRoster = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '← 返回角色列表'));
  btnBackToRoster.type = 'button';
  btnBackToRoster.style.minHeight = '32px';
  btnBackToRoster.style.padding = '4px 10px';
  const detailCharTitle = el('span', 'hp-slider-name', '');
  const btnDeleteChar = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-danger', '🗑️ 移除'));
  btnDeleteChar.type = 'button';
  btnDeleteChar.style.minHeight = '32px';
  btnDeleteChar.style.padding = '4px 9px';
  btnDeleteChar.style.fontSize = '11px';
  detailBackBar.appendChild(btnBackToRoster);
  detailBackBar.appendChild(detailCharTitle);
  detailBackBar.appendChild(btnDeleteChar);
  viewDetail.appendChild(detailBackBar);

  // 角色详情内子 Tab（12维情绪属性调音台 / AI脉搏 & 7维性格基底）
  const detailTabs = el('div', 'hp-nav-tabs');
  detailTabs.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
  const tabBtnMixer = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-nav-btn hp-nav-btn-active', '🎛️ 情绪属性与手动微调')
  );
  tabBtnMixer.type = 'button';
  const tabBtnLogs = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-nav-btn', '🧬 AI脉搏 & 7维基底')
  );
  tabBtnLogs.type = 'button';
  detailTabs.appendChild(tabBtnMixer);
  detailTabs.appendChild(tabBtnLogs);
  viewDetail.appendChild(detailTabs);

  const panelMixer = el('div', 'hp-drawer-body');
  const panelLogs = el('div', 'hp-drawer-body hp-hidden');
  viewDetail.appendChild(panelMixer);
  viewDetail.appendChild(panelLogs);

  const switchDetailTab = (sub) => {
    tabBtnMixer.classList.toggle('hp-nav-btn-active', sub === 'mixer');
    tabBtnLogs.classList.toggle('hp-nav-btn-active', sub === 'logs');
    panelMixer.classList.toggle('hp-hidden', sub !== 'mixer');
    panelLogs.classList.toggle('hp-hidden', sub !== 'logs');
  };
  bindMobileSafeTap(tabBtnMixer, () => switchDetailTab('mixer'));
  bindMobileSafeTap(tabBtnLogs, () => switchDetailTab('logs'));

  // 角色英雄概览卡
  const heroCard = el('div', 'hp-hero-card');
  const heroTop = el('div', 'hp-row-between');
  const heroMain = el('div', 'hp-hero-main');
  const heroEmotionName = el('span', 'hp-hero-emotion', '☀️ 平和');
  const heroEmotionScore = el('span', 'hp-hero-score', '0');
  heroMain.appendChild(heroEmotionName);
  heroMain.appendChild(heroEmotionScore);
  const heroZoneBadge = el('span', 'hp-badge', '常态');
  heroTop.appendChild(heroMain);
  heroTop.appendChild(heroZoneBadge);

  const heroSub = el('div', 'hp-row-between');
  const heroStageBadge = el('span', 'hp-badge hp-badge-ok', '陌生期 · 亲密 12');
  const heroInhibText = el('span', 'hp-muted', '🔒 理智防线 68');
  heroSub.appendChild(heroStageBadge);
  heroSub.appendChild(heroInhibText);
  const heroInhibDetail = el('div', 'hp-muted', '');
  heroCard.appendChild(heroTop);
  heroCard.appendChild(heroSub);
  heroCard.appendChild(heroInhibDetail);
  panelMixer.appendChild(heroCard);

  // 0ms 实时具身表达导演预览盒
  const previewCard = el('div', 'hp-director-preview');
  const previewHead = el('div', 'hp-row-between');
  previewHead.appendChild(el('span', 'hp-section-title', '🎭 实时表演导演预览（每变动 1 点即时响应）'));
  const btnToggleRawPrompt = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '查看注入原文'));
  btnToggleRawPrompt.type = 'button';
  btnToggleRawPrompt.style.minHeight = '26px';
  btnToggleRawPrompt.style.padding = '2px 8px';
  btnToggleRawPrompt.style.fontSize = '11px';
  previewHead.appendChild(btnToggleRawPrompt);
  previewCard.appendChild(previewHead);

  const extremeBannerBox = el('div', 'hp-hidden');
  previewCard.appendChild(extremeBannerBox);

  const metricsStrip = el('div', 'hp-metrics-strip');
  const makeMetricPill = (name) => {
    const box = el('div', 'hp-metric-pill');
    box.appendChild(el('span', '', name));
    const val = el('span', 'hp-metric-val', '0%');
    box.appendChild(val);
    return { box, val };
  };
  const mFrag = makeMetricPill('句式停顿破碎');
  const mCling = makeMetricPill('主动粘人追问');
  const mThorn = makeMetricPill('带刺嘴硬防御');
  const mSoft = makeMetricPill('护甲软化示弱');
  metricsStrip.appendChild(mFrag.box);
  metricsStrip.appendChild(mCling.box);
  metricsStrip.appendChild(mThorn.box);
  metricsStrip.appendChild(mSoft.box);
  previewCard.appendChild(metricsStrip);

  const directorLinesBox = el('div', '');
  directorLinesBox.style.display = 'flex';
  directorLinesBox.style.flexDirection = 'column';
  directorLinesBox.style.gap = '4px';
  previewCard.appendChild(directorLinesBox);

  const rawPromptBox = el('pre', 'hp-code-preview hp-hidden', '');
  previewCard.appendChild(rawPromptBox);
  bindMobileSafeTap(btnToggleRawPrompt, () => rawPromptBox.classList.toggle('hp-hidden'));
  panelMixer.appendChild(previewCard);

  // 手动调参与参数锁定控制台
  const manualBar = el('div', 'hp-manual-bar');
  const manualHead = el('div', 'hp-row-between');
  manualHead.appendChild(el('span', 'hp-section-title', '🖐️ 手动调参与锁定控制'));
  const manualModeBadge = el('span', 'hp-badge hp-badge-ok', '🤖 AI自动 + 可随时手调');
  manualHead.appendChild(manualModeBadge);
  manualBar.appendChild(manualHead);

  const manualModeSwitchWrap = el('label', 'hp-switch');
  const chkCharManualLock = /** @type {HTMLInputElement} */ (el('input'));
  chkCharManualLock.type = 'checkbox';
  manualModeSwitchWrap.appendChild(chkCharManualLock);
  manualModeSwitchWrap.appendChild(
    el('span', '', '开启「纯手动控场锁定」（冻结 AI 与时间自动增减，完全按手动值演绎）'),
  );
  manualBar.appendChild(manualModeSwitchWrap);

  const manualBarBtns = el('div', 'hp-btn-grid');
  const btnApplyManualNow = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary', '⚡ 立即应用到下一句')
  );
  btnApplyManualNow.type = 'button';
  const btnUnlockAllLocks = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn', '🔓 解除全部参数锁')
  );
  btnUnlockAllLocks.type = 'button';
  manualBarBtns.appendChild(btnApplyManualNow);
  manualBarBtns.appendChild(btnUnlockAllLocks);
  manualBar.appendChild(manualBarBtns);
  panelMixer.appendChild(manualBar);

  // 快捷情境模拟按钮组
  const quickCard = el('div', 'hp-card');
  quickCard.appendChild(el('div', 'hp-section-title', '⚡ 快捷情境与时空模拟'));
  const quickGrid = el('div', 'hp-btn-grid');
  const btnSim3Days = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '⏳ 模拟分别 3 天（攒思念）'));
  btnSim3Days.type = 'button';
  const btnSimNight = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '🌙 切换深夜 02:00（降防线）'));
  btnSimNight.type = 'button';
  const btnSimComfort = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '🤍 真诚温柔哄劝（消委屈）'));
  btnSimComfort.type = 'button';
  const btnSimResetMood = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-danger', '🔄 情绪回归角色基准'));
  btnSimResetMood.type = 'button';
  quickGrid.appendChild(btnSim3Days);
  quickGrid.appendChild(btnSimNight);
  quickGrid.appendChild(btnSimComfort);
  quickGrid.appendChild(btnSimResetMood);
  quickCard.appendChild(quickGrid);

  const timeSimRow = el('div', 'hp-row-between');
  const timeSimSwitchWrap = el('label', 'hp-switch');
  const chkSimTime = /** @type {HTMLInputElement} */ (el('input'));
  chkSimTime.type = 'checkbox';
  timeSimSwitchWrap.appendChild(chkSimTime);
  const simTimeText = el('span', '', '启用模拟时钟');
  timeSimSwitchWrap.appendChild(simTimeText);
  const selSimHour = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  selSimHour.style.width = '96px';
  for (let h = 0; h < 24; h += 1) {
    const o = document.createElement('option');
    o.value = String(h);
    o.textContent = `${String(h).padStart(2, '0')}:00`;
    selSimHour.appendChild(o);
  }
  timeSimRow.appendChild(timeSimSwitchWrap);
  timeSimRow.appendChild(selSimHour);
  quickCard.appendChild(timeSimRow);
  panelMixer.appendChild(quickCard);

  // 12 维情绪属性调节矩阵
  /** @type {Record<string, { cardEl: HTMLElement, input: HTMLInputElement, numInput: HTMLInputElement, lockBtn: HTMLButtonElement, badgeEl: HTMLElement, stepBtns: Array<{ btn: HTMLButtonElement, delta: number }> }>} */
  const affectControls = {};
  for (const grp of AFFECT_GROUPS) {
    const grpCard = el('div', 'hp-card');
    grpCard.appendChild(el('div', 'hp-section-title', grp.title));

    for (const key of grp.keys) {
      const spec = AFFECT_SPECS[key];
      const sc = el('div', 'hp-slider-card');
      const head = el('div', 'hp-slider-head');
      const left = el('span', 'hp-slider-name', `${spec.icon} ${spec.label}`);
      left.title = spec.desc;

      const right = el('span', 'hp-slider-right');
      const badgeEl = el('span', 'hp-badge', '常态');
      const lockBtn = /** @type {HTMLButtonElement} */ (el('button', 'hp-lock-btn', '🔓'));
      lockBtn.type = 'button';
      lockBtn.title = '单独锁定/解锁此参数';

      const numInput = /** @type {HTMLInputElement} */ (el('input', 'hp-num-input'));
      numInput.type = 'number';
      numInput.min = String(spec.min);
      numInput.max = String(spec.max);
      numInput.step = '0.5';
      numInput.value = String(spec.defaultVal);
      numInput.style.color = spec.color;

      right.appendChild(badgeEl);
      right.appendChild(lockBtn);
      right.appendChild(numInput);
      head.appendChild(left);
      head.appendChild(right);

      const stepper = el('div', 'hp-manual-stepper');
      const btnM5 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '-5'));
      btnM5.type = 'button';
      const btnM1 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '-1'));
      btnM1.type = 'button';

      const input = /** @type {HTMLInputElement} */ (el('input', 'hp-range'));
      input.type = 'range';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = '1';
      input.value = String(spec.defaultVal);
      input.style.accentColor = spec.color;

      const btnP1 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '+1'));
      btnP1.type = 'button';
      const btnP5 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '+5'));
      btnP5.type = 'button';

      stepper.appendChild(btnM5);
      stepper.appendChild(btnM1);
      stepper.appendChild(input);
      stepper.appendChild(btnP1);
      stepper.appendChild(btnP5);

      sc.appendChild(head);
      sc.appendChild(stepper);
      sc.appendChild(el('div', 'hp-muted', spec.desc));
      grpCard.appendChild(sc);
      affectControls[key] = {
        cardEl: sc,
        input,
        numInput,
        lockBtn,
        badgeEl,
        stepBtns: [
          { btn: btnM5, delta: -5 },
          { btn: btnM1, delta: -1 },
          { btn: btnP1, delta: 1 },
          { btn: btnP5, delta: 5 },
        ],
      };
    }
    panelMixer.appendChild(grpCard);
  }

  // 角色详情子 Tab 2：AI 脉搏时间轴 & 7 维性格基底
  const loreSyncCard = el('div', 'hp-card');
  loreSyncCard.appendChild(el('div', 'hp-section-title', '📖 角色卡与世界书设定同步'));
  const btnBootstrapChar = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary hp-btn-full', '✨ 重新读取角色卡 / 世界书完善当前角色基底')
  );
  btnBootstrapChar.type = 'button';
  loreSyncCard.appendChild(btnBootstrapChar);
  panelLogs.appendChild(loreSyncCard);

  const logsCard = el('div', 'hp-card');
  const logsHead = el('div', 'hp-row-between');
  logsHead.appendChild(el('span', 'hp-section-title', '📈 角色情绪变动脉搏日志'));
  const btnManualTuneNow = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '⚡ 按最近对话调参一次'));
  btnManualTuneNow.type = 'button';
  btnManualTuneNow.style.minHeight = '28px';
  btnManualTuneNow.style.fontSize = '11px';
  logsHead.appendChild(btnManualTuneNow);
  logsCard.appendChild(logsHead);
  const timelineBox = el('div', 'hp-timeline');
  logsCard.appendChild(timelineBox);
  panelLogs.appendChild(logsCard);

  const traitsCard = el('div', 'hp-card');
  traitsCard.appendChild(el('div', 'hp-section-title', '🧬 7 维角色性格基底（滑块 / ±1 / 手输数字）'));
  /** @type {Record<string, { input: HTMLInputElement, numInput: HTMLInputElement, stepBtns: Array<{ btn: HTMLButtonElement, delta: number }> }>} */
  const traitControls = {};
  for (const key of TRAIT_KEYS) {
    const spec = TRAIT_SPECS[key];
    const sc = el('div', 'hp-slider-card');
    const head = el('div', 'hp-slider-head');
    head.appendChild(el('span', 'hp-slider-name', spec.label));
    const numInput = /** @type {HTMLInputElement} */ (el('input', 'hp-num-input'));
    numInput.type = 'number';
    numInput.min = '0';
    numInput.max = '100';
    numInput.step = '1';
    numInput.value = String(spec.defaultVal);
    head.appendChild(numInput);

    const stepper = el('div', 'hp-manual-stepper');
    const btnM5 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '-5'));
    btnM5.type = 'button';
    const btnM1 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '-1'));
    btnM1.type = 'button';
    const input = /** @type {HTMLInputElement} */ (el('input', 'hp-range'));
    input.type = 'range';
    input.min = '0';
    input.max = '100';
    input.step = '1';
    input.value = String(spec.defaultVal);
    const btnP1 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '+1'));
    btnP1.type = 'button';
    const btnP5 = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '+5'));
    btnP5.type = 'button';
    stepper.appendChild(btnM5);
    stepper.appendChild(btnM1);
    stepper.appendChild(input);
    stepper.appendChild(btnP1);
    stepper.appendChild(btnP5);

    sc.appendChild(head);
    sc.appendChild(stepper);
    sc.appendChild(el('div', 'hp-muted', `0 = ${spec.low}  ↔  100 = ${spec.high}`));
    traitsCard.appendChild(sc);
    traitControls[key] = {
      input,
      numInput,
      stepBtns: [
        { btn: btnM5, delta: -5 },
        { btn: btnM1, delta: -1 },
        { btn: btnP1, delta: 1 },
        { btn: btnP5, delta: 5 },
      ],
    };
  }

  traitsCard.appendChild(el('div', 'hp-section-title', '⚓ 5 维个人情绪回落基准线'));
  const baselineGrid = el('div', 'hp-btn-grid');
  /** @type {Record<string, HTMLInputElement>} */
  const baselineInputs = {};
  for (const b of BASELINE_SPECS) {
    const f = el('div', 'hp-field');
    f.appendChild(el('label', 'hp-label', b.label));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
    inp.type = 'number';
    inp.min = String(b.min);
    inp.max = String(b.max);
    inp.step = '1';
    f.appendChild(inp);
    baselineGrid.appendChild(f);
    baselineInputs[b.key] = inp;
  }
  traitsCard.appendChild(baselineGrid);

  const makeInputField = (labelTxt, ph) => {
    const f = el('div', 'hp-field');
    f.appendChild(el('label', 'hp-label', labelTxt));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
    inp.type = 'text';
    inp.placeholder = ph;
    f.appendChild(inp);
    return { f, inp };
  };
  const fldSpeech = makeInputField('语言风格底色', '例如：简短克制，害羞时爱反问掩饰');
  const fldLandmines = makeInputField('情绪雷区（逗号分隔）', '例如：欺骗, 爽约, 拿别人对比');
  const fldSoothers = makeInputField('安抚喜好（逗号分隔）', '例如：摸头, 热奶茶, 真诚道歉');
  traitsCard.appendChild(fldSpeech.f);
  traitsCard.appendChild(fldLandmines.f);
  traitsCard.appendChild(fldSoothers.f);

  const sleepRow = el('div', 'hp-btn-grid');
  const fldSleepStart = makeInputField('深夜卸防起始点(0-23)', '23');
  fldSleepStart.inp.type = 'number';
  const fldSleepEnd = makeInputField('深夜卸防结束点(0-23)', '5');
  fldSleepEnd.inp.type = 'number';
  sleepRow.appendChild(fldSleepStart.f);
  sleepRow.appendChild(fldSleepEnd.f);
  traitsCard.appendChild(sleepRow);
  panelLogs.appendChild(traitsCard);

  // ==================== 主视图 C：主力 API 与全局设置页 ====================
  const settingsBackBar = el('div', 'hp-back-bar');
  const btnBackFromSettings = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '← 返回角色列表'));
  btnBackFromSettings.type = 'button';
  btnBackFromSettings.style.minHeight = '32px';
  settingsBackBar.appendChild(btnBackFromSettings);
  settingsBackBar.appendChild(el('span', 'hp-slider-name', '⚙️ 全局开关与主力 API'));
  viewSettings.appendChild(settingsBackBar);

  const globalCard = el('div', 'hp-card');
  const makeCheck = (text) => {
    const lbl = el('label', 'hp-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = makeCheck('启用 HumanPulse 情绪表演导演注入');
  const swAutoTune = makeCheck('每轮对话后 AI 自动为在场已录入角色调节参数');
  const swAutoBoot = makeCheck('新角色在对话出现时自动录入并读取世界书设定');
  const swShowHud = makeCheck('在屏幕显示心脉悬浮胶囊按钮');
  globalCard.appendChild(swEnabled.lbl);
  globalCard.appendChild(swAutoTune.lbl);
  globalCard.appendChild(swAutoBoot.lbl);
  globalCard.appendChild(swShowHud.lbl);

  const sensWrap = el('div', 'hp-slider-card');
  const sensHead = el('div', 'hp-slider-head');
  sensHead.appendChild(el('span', 'hp-slider-name', '全局情绪波动灵敏度倍率'));
  const sensValEl = el('span', 'hp-mono', '1.0x');
  sensHead.appendChild(sensValEl);
  const sensInput = /** @type {HTMLInputElement} */ (el('input', 'hp-range'));
  sensInput.type = 'range';
  sensInput.min = '0.5';
  sensInput.max = '1.6';
  sensInput.step = '0.1';
  sensWrap.appendChild(sensHead);
  sensWrap.appendChild(sensInput);
  globalCard.appendChild(sensWrap);
  viewSettings.appendChild(globalCard);

  const apiCard = el('div', 'hp-card');
  apiCard.appendChild(el('div', 'hp-section-title', '🔌 主力情绪推理 API（支持 /models 自动索引模型名）'));
  const fldBaseUrl = makeInputField('Base URL（OpenAI 兼容，末尾含 /v1）', 'https://api.openai.com/v1');
  const fldApiKey = makeInputField('API Key', 'sk-...');
  fldApiKey.inp.type = 'password';
  apiCard.appendChild(fldBaseUrl.f);
  apiCard.appendChild(fldApiKey.f);

  const btnFetchModels = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary hp-btn-full', '🔍 自动索引可用模型列表 (/models)')
  );
  btnFetchModels.type = 'button';
  const apiProbeBox = el('div', 'hp-status-banner hp-hidden', '');
  apiCard.appendChild(btnFetchModels);
  apiCard.appendChild(apiProbeBox);

  const modelSelWrap = el('div', 'hp-field');
  modelSelWrap.appendChild(el('label', 'hp-label', '从已索引模型中点选'));
  const selIndexedModels = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  selIndexedModels.appendChild(el('option', '', '-- 点击上方按钮自动拉取模型列表 --'));
  modelSelWrap.appendChild(selIndexedModels);
  apiCard.appendChild(modelSelWrap);

  const fldModelName = makeInputField('当前使用模型名称（可点选或手填）', '例如：gemini-2.5-flash / deepseek-chat');
  apiCard.appendChild(fldModelName.f);

  const apiBtnRow = el('div', 'hp-btn-grid');
  const btnSaveApi = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-primary', '💾 保存 API 配置'));
  btnSaveApi.type = 'button';
  const btnTestApi = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '⚡ 测试连通性'));
  btnTestApi.type = 'button';
  apiBtnRow.appendChild(btnSaveApi);
  apiBtnRow.appendChild(btnTestApi);
  apiCard.appendChild(apiBtnRow);
  viewSettings.appendChild(apiCard);

  // 左下角酒馆魔法棒菜单双保险快捷入口
  const ensureWandEntry = () => {
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !menu.querySelector('.hp-wand-entry')) {
      const item = el('div', 'list-group-item flex-container flexGap5 hp-wand-entry');
      item.style.cursor = 'pointer';
      item.style.touchAction = 'manipulation';
      item.appendChild(el('span', '', '💓'));
      item.appendChild(el('span', '', 'HumanPulse 心脉角色面板'));
      bindMobileSafeTap(item, () => {
        if (typeof externalOpenAndResetFn === 'function') externalOpenAndResetFn();
      });
      menu.appendChild(item);
    }
  };
  ensureWandEntry();

  // ==================== 视图状态机与实时渲染 ====================
  let isOpen = false;
  /** @type {'roster' | 'detail' | 'settings'} */
  let currentView = 'roster';
  /** @type {string | null} */
  let selectedCharKey = null;
  /** @type {any} */
  let draftCharState = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;

  const setView = (nextView) => {
    currentView = nextView;
    viewRoster.classList.toggle('hp-hidden', nextView !== 'roster');
    viewDetail.classList.toggle('hp-hidden', nextView !== 'detail');
    viewSettings.classList.toggle('hp-hidden', nextView !== 'settings');
    scrollWrap.scrollTop = 0;
  };

  const renderDetailDraft = (state, settings) => {
    if (!state) return;
    detailCharTitle.textContent = `💓 ${state.characterName}`;
    const effDate = controller.getEffectiveDate(settings);
    const inhib = computeInhibition(state, effDate);
    if (!inhib.breakdown.isOverridden) {
      state.affect.inhibition = inhib.inhibition;
    }
    const preview = buildLivePreviewSummary(state, effDate);
    const dom = preview.dominant;

    heroCard.classList.toggle('hp-hero-extreme', dom.isExtreme);
    heroEmotionName.textContent = `${dom.icon} ${state.characterName} · ${dom.label}`;
    heroEmotionScore.textContent = `${fmtScore(dom.value)} 点`;
    heroZoneBadge.textContent = dom.zoneLabel;
    heroZoneBadge.className = `hp-badge ${dom.isExtreme ? 'hp-badge-extreme' : dom.zone === 'elevated' ? 'hp-badge-elevated' : ''}`;

    const stg = STAGE_NAMES[state.relationshipStage] || state.relationshipStage;
    heroStageBadge.textContent = `${stg} · 亲密 ${fmtScore(state.affect.intimacy)}`;
    heroInhibText.textContent = `🔒 理智防线 ${fmtScore(inhib.inhibition)}${inhib.breakdown.isOverridden ? ' (已锁定)' : ''}`;
    heroInhibDetail.textContent =
      `基线 ${fmtScore(inhib.breakdown.baseGuard)} ｜ ${inhib.isLateNight ? '🌙深夜' : '☀️白天'} -${fmtScore(inhib.breakdown.circadianDiscount)}（窗口 ${inhib.sleepWindow}） ｜ 疲惫 -${fmtScore(inhib.breakdown.fatigueDiscount)} ｜ 脆弱 -${fmtScore(inhib.breakdown.vulnerabilityDiscount)} ｜ 怒气破防 -${fmtScore(inhib.breakdown.angerBreakDiscount)}`;

    mFrag.val.textContent = `${fmtScore(preview.metrics.speechFragmentation)}%`;
    mCling.val.textContent = `${fmtScore(preview.metrics.proactiveClinginess)}%`;
    mThorn.val.textContent = `${fmtScore(preview.metrics.thornyDefensiveness)}%`;
    mSoft.val.textContent = `${fmtScore(preview.metrics.softnessYield)}%`;

    if (preview.activeExtremes.length > 0) {
      extremeBannerBox.className = 'hp-director-extreme-banner';
      extremeBannerBox.textContent = `🔥 极端表现已激活：${preview.activeExtremes.map((e) => `${e.title}（${e.directive}）`).join(' ｜ ')}`;
    } else {
      extremeBannerBox.className = 'hp-hidden';
      extremeBannerBox.textContent = '';
    }

    clear(directorLinesBox);
    for (const line of preview.previewLines) {
      directorLinesBox.appendChild(el('div', 'hp-director-line', line));
    }
    rawPromptBox.textContent = preview.promptPreview;

    const locks = state.manualLocks || { characterLocked: false, lockedAffectKeys: [] };
    const lockedSet = new Set(Array.isArray(locks.lockedAffectKeys) ? locks.lockedAffectKeys : []);
    const isCharLocked = locks.characterLocked === true;
    chkCharManualLock.checked = isCharLocked;
    manualBar.classList.toggle('hp-manual-bar-locked', isCharLocked || lockedSet.size > 0);
    if (isCharLocked) {
      manualModeBadge.textContent = '🔒 纯手动控场中';
      manualModeBadge.className = 'hp-badge hp-badge-elevated';
    } else if (lockedSet.size > 0) {
      manualModeBadge.textContent = `🖐️ 已锁 ${lockedSet.size} 项 + AI协同`;
      manualModeBadge.className = 'hp-badge hp-badge-elevated';
    } else {
      manualModeBadge.textContent = '🤖 AI自动 + 可随时手调';
      manualModeBadge.className = 'hp-badge hp-badge-ok';
    }

    for (const key of AFFECT_KEYS) {
      const ctrl = affectControls[key];
      const val = key === 'inhibition' ? inhib.inhibition : state.affect[key];
      const z = getAffectZone(key, val);
      const isKeyLocked =
        isCharLocked ||
        lockedSet.has(key) ||
        (key === 'inhibition' && inhib.breakdown.isOverridden);

      ctrl.cardEl.classList.toggle('hp-slider-card-locked', isKeyLocked);
      ctrl.lockBtn.classList.toggle('hp-lock-btn-active', isKeyLocked);
      ctrl.lockBtn.textContent = isKeyLocked ? '🔒已锁' : '🔓';
      ctrl.badgeEl.textContent = getZoneLabel(z);
      ctrl.badgeEl.className = `hp-badge ${z === 'extreme_high' || z === 'extreme_low' ? 'hp-badge-extreme' : z === 'elevated' ? 'hp-badge-elevated' : ''}`;
      if (document.activeElement !== ctrl.numInput) {
        ctrl.numInput.value = fmtScore(val);
      }
      if (document.activeElement !== ctrl.input) {
        ctrl.input.value = String(Math.round(val));
      }
    }

    const hh = String(effDate.getHours()).padStart(2, '0');
    const mm = String(effDate.getMinutes()).padStart(2, '0');
    chkSimTime.checked = settings.enableTimeOverride === true;
    simTimeText.textContent = settings.enableTimeOverride ? `模拟时钟 ${hh}:${mm}` : `真实时钟 ${hh}:${mm}`;
    selSimHour.value = String(effDate.getHours());

    for (const k of TRAIT_KEYS) {
      if (document.activeElement !== traitControls[k].input) {
        traitControls[k].input.value = String(Math.round(state.traits[k]));
      }
      if (document.activeElement !== traitControls[k].numInput) {
        traitControls[k].numInput.value = fmtScore(state.traits[k]);
      }
    }
    for (const b of BASELINE_SPECS) {
      const bInp = baselineInputs[b.key];
      if (bInp && document.activeElement !== bInp) {
        bInp.value = fmtScore(state.profile.baselines[b.key]);
      }
    }
    if (document.activeElement !== fldSpeech.inp) fldSpeech.inp.value = state.profile.speechStyle || '';
    if (document.activeElement !== fldLandmines.inp) fldLandmines.inp.value = (state.profile.landmines || []).join(', ');
    if (document.activeElement !== fldSoothers.inp) fldSoothers.inp.value = (state.profile.soothers || []).join(', ');
    if (document.activeElement !== fldSleepStart.inp) fldSleepStart.inp.value = String(state.profile.sleepSchedule.lateNightStartHour);
    if (document.activeElement !== fldSleepEnd.inp) fldSleepEnd.inp.value = String(state.profile.sleepSchedule.lateNightEndHour);

    clear(timelineBox);
    const logs = Array.isArray(state.history) ? state.history.slice().reverse() : [];
    if (logs.length === 0) {
      timelineBox.appendChild(el('div', 'hp-muted', '暂无调参记录（发送对话或手动调参后自动记录）'));
    } else {
      for (const item of logs.slice(0, 15)) {
        const box = el('div', 'hp-log-item');
        const t = new Date(item.timestamp);
        const timeStr = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
        const srcTag = item.source === 'ai' ? '🤖 AI自动' : item.source === 'local' ? '⚡ 本地估算' : item.source === 'time' ? '⏳ 时间演化' : '🖐️ 手动调整';
        box.appendChild(el('div', 'hp-muted', `${timeStr} · ${srcTag}${item.reason ? ` — ${item.reason}` : ''}`));
        const chips = el('div', 'hp-delta-chips');
        const entries = Object.entries(item.appliedDeltas || {});
        if (entries.length === 0) {
          chips.appendChild(el('span', 'hp-muted', '情绪平稳维持'));
        } else {
          for (const [k, d] of entries) {
            const sp = AFFECT_SPECS[k];
            const label = sp ? `${sp.icon}${sp.label}` : k;
            const sign = d > 0 ? `+${fmtScore(d)}` : fmtScore(d);
            chips.appendChild(el('span', d > 0 ? 'hp-delta-pos' : 'hp-delta-neg', `${label} ${sign}`));
          }
        }
        box.appendChild(chips);
        timelineBox.appendChild(box);
      }
    }
  };

  const syncSettingsInputs = (settings) => {
    swEnabled.chk.checked = settings.enabled !== false;
    swAutoTune.chk.checked = settings.autoTuneOnMessage !== false;
    swAutoBoot.chk.checked = settings.autoBootstrapFromWorldInfo !== false;
    swShowHud.chk.checked = settings.showFloatingHud !== false;
    sensInput.value = String(settings.sensitivity);
    sensValEl.textContent = `${settings.sensitivity.toFixed(1)}x`;
    if (document.activeElement !== fldBaseUrl.inp) fldBaseUrl.inp.value = settings.api.baseUrl || '';
    if (document.activeElement !== fldApiKey.inp) fldApiKey.inp.value = settings.api.apiKey || '';
    if (document.activeElement !== fldModelName.inp) fldModelName.inp.value = settings.api.model || '';
  };

  function mutateSelectedCharacter(mutator, debounce = true) {
    if (!selectedCharKey || !draftCharState) return;
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);
    mutator(draftCharState);
    renderDetailDraft(draftCharState, settings);

    const targetKey = selectedCharKey;
    const commit = () => {
      controller.updateCharacterFromUI(targetKey, (draft) => {
        mutator(draft);
        return draft;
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
    }, 140);
  }

  const refreshHud = async () => {
    ensureWandEntry();
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);

    const visible = settings.showFloatingHud !== false;
    applyFabPos(posRight, posBottom, visible);

    // 悬浮球文案：未录入角色时保持简洁「💓 心脉面板」，已录入当前对话角色时展示简要色环
    if (snap.activeState) {
      const dom = computeDominantEmotion(snap.activeState);
      fabText.textContent = `${dom.icon} ${snap.activeState.characterName} · ${fmtScore(dom.value)}`;
      fabOrb.style.setProperty('background', dom.color, 'important');
      fabOrb.style.setProperty('box-shadow', `0 0 9px ${dom.color}`, 'important');
      styleFabShell(dom.color, dom.isExtreme);
    } else {
      fabText.textContent = '💓 心脉面板';
      fabOrb.style.setProperty('background', '#a78bfa', 'important');
      styleFabShell('#a78bfa', false);
    }

    statusBanner.textContent = snap.statusMessage || '心脉引擎已就绪';
    statusBanner.classList.toggle('hp-status-err', Boolean(snap.lastError));

    if (!isOpen) return;

    syncSettingsInputs(settings);
    const allChars = await controller.getAllCharacters();
    rosterCountTitle.textContent = `📋 已录入角色列表 (${allChars.length})`;

    // 检测当前聊天窗口是否有尚未录入的角色，提供一键录入按钮（绝不未点先展示属性）
    const detected = snap.detectedIdentity;
    const isDetectedAlreadyEnrolled =
      detected && allChars.some((c) => c.characterKey === detected.characterKey);
    if (detected && !isDetectedAlreadyEnrolled) {
      quickEnrollCurrentBox.classList.remove('hp-hidden');
      quickEnrollCurrentBtn.textContent = `✨ 一键录入当前聊天角色「${detected.characterName}」（自动读取世界书）`;
    } else {
      quickEnrollCurrentBox.classList.add('hp-hidden');
    }

    if (allChars.length === 0) {
      emptyRosterBox.classList.remove('hp-hidden');
      rosterListBox.classList.add('hp-hidden');
      clear(rosterListBox);
      if (currentView === 'detail') {
        selectedCharKey = null;
        draftCharState = null;
        setView('roster');
      }
      return;
    }

    // 已有录入角色：渲染角色名录卡片，点击卡片才进入属性详情视图
    emptyRosterBox.classList.add('hp-hidden');
    rosterListBox.classList.remove('hp-hidden');
    clear(rosterListBox);

    for (const c of allChars) {
      const dom = computeDominantEmotion(c);
      const isCurrentChat =
        (snap.activeCharacterKey && c.characterKey === snap.activeCharacterKey) ||
        (detected && c.characterKey === detected.characterKey);
      const stg = STAGE_NAMES[c.relationshipStage] || c.relationshipStage;
      const lockedTag = c.manualLocks?.characterLocked
        ? ' · 🔒纯手动'
        : c.manualLocks?.lockedAffectKeys?.length > 0
          ? ` · 🔒锁${c.manualLocks.lockedAffectKeys.length}项`
          : '';

      const card = el('div', 'hp-roster-card');
      const main = el('div', 'hp-roster-card-main');
      const titleRow = el('div', 'hp-roster-name', `${dom.icon} ${c.characterName}`);
      if (isCurrentChat) {
        titleRow.appendChild(el('span', 'hp-badge hp-badge-ok', '当前对话'));
      }
      main.appendChild(titleRow);
      main.appendChild(
        el('div', 'hp-muted', `${stg} · 主导 ${dom.label} ${fmtScore(dom.value)} 点${lockedTag}`),
      );

      const enterTag = el('span', 'hp-roster-enter-tag', '点进查看属性 →');
      card.appendChild(main);
      card.appendChild(enterTag);

      bindMobileSafeTap(card, () => {
        selectedCharKey = c.characterKey;
        draftCharState = normalizeCharacterState(c);
        setView('detail');
        renderDetailDraft(draftCharState, settings);
      });
      rosterListBox.appendChild(card);
    }

    // 若当前已在某个角色详情页内，同步刷新该角色的数据；若该角色已被删除则退回角色列表
    if (currentView === 'detail') {
      const found = allChars.find((c) => c.characterKey === selectedCharKey);
      if (!found) {
        selectedCharKey = null;
        draftCharState = null;
        setView('roster');
      } else {
        draftCharState = normalizeCharacterState(found);
        renderDetailDraft(draftCharState, settings);
      }
    }
  };

  // ==================== 拖拽手柄（仅绑定在左侧 ⠿ 手柄，绝不干扰右侧按钮点击！） ====================
  const startGripDrag = (startClientX, startClientY, moveEvent, endEvent, getCoords) => {
    const rect = fabHost.getBoundingClientRect();
    const origRight = Math.max(6, window.innerWidth - rect.right);
    const origBottom = Math.max(64, window.innerHeight - rect.bottom);
    let moved = false;

    const onMove = (ev) => {
      const pt = getCoords(ev);
      if (!pt) return;
      const dx = pt.x - startClientX;
      const dy = pt.y - startClientY;
      if (Math.hypot(dx, dy) > 14) moved = true;
      if (!moved) return;
      if (ev.cancelable) ev.preventDefault();
      posRight = Math.round(clamp(origRight - dx, 6, Math.max(6, window.innerWidth - 130), 12));
      posBottom = Math.round(clamp(origBottom - dy, 60, Math.max(60, window.innerHeight - 75), 104));
      applyFabPos(posRight, posBottom, true);
    };

    const onEnd = () => {
      window.removeEventListener(moveEvent, onMove);
      window.removeEventListener(endEvent, onEnd);
      if (moved) {
        try {
          localStorage.setItem('hp_hud_pos_v2', JSON.stringify({ right: posRight, bottom: posBottom }));
        } catch {
          // ignore
        }
      } else {
        // 轻触手柄未拖动时，同样贴心打开弹窗
        toggleModalOpen();
      }
    };

    window.addEventListener(moveEvent, onMove, { passive: false });
    window.addEventListener(endEvent, onEnd);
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

  // ==================== 打开/关闭弹窗主控（默认打开到角色列表主页！） ====================
  const openModalToRoster = async () => {
    isOpen = true;
    if (!selectedCharKey) {
      setView('roster');
    }
    setModalOpen(true);
    await controller.syncActiveCharacter({ enrollIfMissing: false });
    await refreshHud();
  };

  const toggleModalOpen = async () => {
    if (isOpen) {
      isOpen = false;
      setModalOpen(false);
      return;
    }
    // 每次重新点开悬浮球，回到清晰的角色列表主页（点进角色才看属性）
    selectedCharKey = null;
    draftCharState = null;
    setView('roster');
    await openModalToRoster();
  };

  externalOpenAndResetFn = async () => {
    posRight = 12;
    posBottom = 104;
    try {
      localStorage.removeItem('hp_hud_pos_v2');
    } catch {
      // ignore
    }
    applyFabPos(posRight, posBottom, true);
    selectedCharKey = null;
    draftCharState = null;
    setView('roster');
    await openModalToRoster();
  };

  bindMobileSafeTap(fabOpenBtn, () => toggleModalOpen());
  bindMobileSafeTap(btnClose, () => {
    isOpen = false;
    setModalOpen(false);
  });

  bindMobileSafeTap(btnBackToRoster, () => {
    selectedCharKey = null;
    draftCharState = null;
    setView('roster');
    refreshHud();
  });

  bindMobileSafeTap(btnGoSettings, () => {
    setView(currentView === 'settings' ? 'roster' : 'settings');
    refreshHud();
  });

  bindMobileSafeTap(btnBackFromSettings, () => {
    setView('roster');
    refreshHud();
  });

  // ==================== 角色录入与删除事件 ====================
  bindMobileSafeTap(btnToggleEnrollForm, () => {
    const hidden = enrollBox.classList.toggle('hp-hidden');
    if (!hidden) {
      clear(enrollSelect);
      enrollSelect.appendChild(el('option', '', '-- 可选：从酒馆角色卡列表选择 --'));
      for (const c of controller.getKnownSTCharacters()) {
        const opt = document.createElement('option');
        opt.value = c.characterKey;
        opt.dataset.name = c.characterName;
        opt.textContent = `${c.characterName} (${c.characterId})`;
        enrollSelect.appendChild(opt);
      }
    }
  });

  enrollSelect.addEventListener('change', () => {
    const opt = enrollSelect.selectedOptions?.[0];
    if (opt && opt.dataset.name) {
      enrollInput.value = opt.dataset.name;
    }
  });

  bindMobileSafeTap(btnCancelEnroll, () => enrollBox.classList.add('hp-hidden'));

  bindMobileSafeTap(btnConfirmEnroll, async () => {
    const typedName = enrollInput.value.trim();
    const chosenKey = enrollSelect.value || typedName;
    if (!typedName && !chosenKey) return;
    btnConfirmEnroll.disabled = true;
    statusBanner.textContent = '正在录入新角色档案…';
    try {
      await controller.ensureCharacterProfile(chosenKey, typedName || chosenKey, {
        readWorldInfo: Boolean(chkEnrollReadLore.checked),
      });
      enrollInput.value = '';
      enrollBox.classList.add('hp-hidden');
      // 录入完成后停留在角色名录并高亮展示新卡片，用户点进角色卡片后查看属性
      setView('roster');
      await refreshHud();
    } finally {
      btnConfirmEnroll.disabled = false;
    }
  });

  bindMobileSafeTap(quickEnrollCurrentBtn, async () => {
    quickEnrollCurrentBtn.disabled = true;
    statusBanner.textContent = '正在录入当前角色并读取世界书设定…';
    try {
      await controller.enrollCurrentCharacter({ readWorldInfo: true });
      setView('roster');
      await refreshHud();
    } finally {
      quickEnrollCurrentBtn.disabled = false;
    }
  });

  bindMobileSafeTap(btnDeleteChar, async () => {
    if (!selectedCharKey) return;
    await controller.deleteCharacterProfile(selectedCharKey);
    selectedCharKey = null;
    draftCharState = null;
    setView('roster');
    await refreshHud();
  });

  // ==================== 角色详情内手动调参与锁定事件 ====================
  chkCharManualLock.addEventListener('change', async () => {
    if (!selectedCharKey) return;
    await controller.toggleCharacterManualMode(selectedCharKey, Boolean(chkCharManualLock.checked));
    await refreshHud();
  });

  bindMobileSafeTap(btnApplyManualNow, async () => {
    if (!selectedCharKey) return;
    await controller.applyManualInjectionNow(selectedCharKey);
    await refreshHud();
  });

  bindMobileSafeTap(btnUnlockAllLocks, async () => {
    if (!selectedCharKey) return;
    await controller.unlockAllAffectKeys(selectedCharKey);
    await refreshHud();
  });

  const applyManualAffectVal = (key, rawVal, debounceSave = true) => {
    if (!draftCharState) return;
    const spec = AFFECT_SPECS[key];
    const clamped = round1(clamp(rawVal, spec.min, spec.max, draftCharState.affect[key]));
    mutateSelectedCharacter((draft) => {
      if (key === 'inhibition') {
        draft.affect.inhibitionOverride = clamped;
        draft.affect.inhibition = clamped;
      } else {
        draft.affect[key] = clamped;
      }
    }, debounceSave);
  };

  for (const key of AFFECT_KEYS) {
    const ctrl = affectControls[key];
    ctrl.input.addEventListener('input', () => {
      applyManualAffectVal(key, Number(ctrl.input.value), true);
    });
    ctrl.numInput.addEventListener('change', () => {
      applyManualAffectVal(key, Number(ctrl.numInput.value), false);
    });
    ctrl.numInput.addEventListener('input', () => {
      const parsed = Number(ctrl.numInput.value);
      if (Number.isFinite(parsed) && ctrl.numInput.value.trim() !== '' && ctrl.numInput.value.trim() !== '-') {
        applyManualAffectVal(key, parsed, true);
      }
    });
    for (const { btn, delta } of ctrl.stepBtns) {
      bindMobileSafeTap(btn, () => {
        if (!draftCharState) return;
        const cur =
          key === 'inhibition' && draftCharState.affect.inhibitionOverride !== null
            ? draftCharState.affect.inhibitionOverride
            : draftCharState.affect[key];
        applyManualAffectVal(key, cur + delta, true);
      });
    }
    bindMobileSafeTap(ctrl.lockBtn, async () => {
      if (!selectedCharKey || !draftCharState) return;
      const locks = draftCharState.manualLocks || { characterLocked: false, lockedAffectKeys: [] };
      const curLocked =
        locks.lockedAffectKeys.includes(key) ||
        (key === 'inhibition' && draftCharState.affect.inhibitionOverride !== null);
      await controller.toggleAffectKeyLock(selectedCharKey, key, !curLocked);
      await refreshHud();
    });
  }

  bindMobileSafeTap(btnSim3Days, async () => {
    if (!selectedCharKey) return;
    await controller.simulateSeparationHours(selectedCharKey, 72);
    await refreshHud();
  });
  bindMobileSafeTap(btnSimNight, async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enableTimeOverride = true;
    const d = new Date();
    d.setHours(2, 0, 0, 0);
    next.simulatedTimeMs = d.getTime();
    await controller.updateSettings(next);
    await refreshHud();
  });
  bindMobileSafeTap(btnSimComfort, async () => {
    if (!selectedCharKey) return;
    await controller.applyManualScenario(
      selectedCharKey,
      { valence: 14, grievance: -15, anger: -16, vulnerability: 12, trust: 3 },
      '沙盒模拟：真诚温柔哄劝与安抚',
      { isSincereComfort: true },
    );
    await refreshHud();
  });
  bindMobileSafeTap(btnSimResetMood, async () => {
    if (!selectedCharKey) return;
    await controller.resetCharacterToBaseline(selectedCharKey);
    await refreshHud();
  });

  chkSimTime.addEventListener('change', async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enableTimeOverride = Boolean(chkSimTime.checked);
    if (next.enableTimeOverride && !next.simulatedTimeMs) {
      const d = new Date();
      d.setHours(Number(selSimHour.value) || 2, 0, 0, 0);
      next.simulatedTimeMs = d.getTime();
    }
    await controller.updateSettings(next);
    await refreshHud();
  });
  selSimHour.addEventListener('change', async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enableTimeOverride = true;
    const d = new Date(next.simulatedTimeMs || Date.now());
    d.setHours(Number(selSimHour.value) || 0, 0, 0, 0);
    next.simulatedTimeMs = d.getTime();
    await controller.updateSettings(next);
    await refreshHud();
  });

  const applyManualTraitVal = (k, rawVal, debounceSave = true) => {
    if (!draftCharState) return;
    const clamped = round1(clamp(rawVal, 0, 100, draftCharState.traits[k]));
    traitControls[k].input.value = String(Math.round(clamped));
    if (document.activeElement !== traitControls[k].numInput) {
      traitControls[k].numInput.value = fmtScore(clamped);
    }
    mutateSelectedCharacter((draft) => {
      draft.traits[k] = clamped;
    }, debounceSave);
  };

  for (const k of TRAIT_KEYS) {
    const tc = traitControls[k];
    tc.input.addEventListener('input', () => applyManualTraitVal(k, Number(tc.input.value), true));
    tc.numInput.addEventListener('change', () => applyManualTraitVal(k, Number(tc.numInput.value), false));
    for (const { btn, delta } of tc.stepBtns) {
      bindMobileSafeTap(btn, () => {
        if (!draftCharState) return;
        applyManualTraitVal(k, draftCharState.traits[k] + delta, true);
      });
    }
  }

  for (const b of BASELINE_SPECS) {
    const bInp = baselineInputs[b.key];
    bInp.addEventListener('change', () => {
      if (!draftCharState) return;
      const v = round1(clamp(Number(bInp.value), b.min, b.max, draftCharState.profile.baselines[b.key]));
      bInp.value = fmtScore(v);
      mutateSelectedCharacter((draft) => {
        draft.profile.baselines[b.key] = v;
      }, false);
    });
  }

  const splitList = (s) => s.split(/[,，、;；]+/).map((x) => x.trim()).filter(Boolean);
  fldSpeech.inp.addEventListener('change', () => {
    mutateSelectedCharacter((d) => { d.profile.speechStyle = fldSpeech.inp.value.trim(); }, false);
  });
  fldLandmines.inp.addEventListener('change', () => {
    mutateSelectedCharacter((d) => { d.profile.landmines = splitList(fldLandmines.inp.value); }, false);
  });
  fldSoothers.inp.addEventListener('change', () => {
    mutateSelectedCharacter((d) => { d.profile.soothers = splitList(fldSoothers.inp.value); }, false);
  });
  const saveSleep = () => {
    const s = Math.round(clamp(Number(fldSleepStart.inp.value), 0, 23, 23));
    const e = Math.round(clamp(Number(fldSleepEnd.inp.value), 0, 23, 5));
    mutateSelectedCharacter((d) => {
      d.profile.sleepSchedule = { lateNightStartHour: s, lateNightEndHour: e };
    }, false);
  };
  fldSleepStart.inp.addEventListener('change', saveSleep);
  fldSleepEnd.inp.addEventListener('change', saveSleep);

  bindMobileSafeTap(btnBootstrapChar, async () => {
    if (!selectedCharKey) return;
    btnBootstrapChar.disabled = true;
    statusBanner.textContent = '正在读取角色卡与世界书设定…';
    try {
      const res = await controller.bootstrapCharacter(selectedCharKey, true);
      statusBanner.textContent = res.message;
      await refreshHud();
    } finally {
      btnBootstrapChar.disabled = false;
    }
  });

  bindMobileSafeTap(btnManualTuneNow, async () => {
    btnManualTuneNow.disabled = true;
    statusBanner.textContent = '正在分析最新一轮对话…';
    try {
      await controller.runAutoTuneForRecentChat();
      await refreshHud();
    } finally {
      btnManualTuneNow.disabled = false;
    }
  });

  // ==================== 全局开关与主力 API 事件 ====================
  const saveGlobalAndApi = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swEnabled.chk.checked);
    next.autoTuneOnMessage = Boolean(swAutoTune.chk.checked);
    next.autoBootstrapFromWorldInfo = Boolean(swAutoBoot.chk.checked);
    next.showFloatingHud = Boolean(swShowHud.chk.checked);
    next.sensitivity = round1(clamp(Number(sensInput.value), 0.5, 1.6, 1.0));
    next.api.baseUrl = fldBaseUrl.inp.value.trim();
    next.api.apiKey = fldApiKey.inp.value.trim();
    next.api.model = fldModelName.inp.value.trim();
    await controller.updateSettings(next);
  };

  for (const chk of [swEnabled.chk, swAutoTune.chk, swAutoBoot.chk, swShowHud.chk]) {
    chk.addEventListener('change', () => saveGlobalAndApi());
  }
  sensInput.addEventListener('input', () => {
    sensValEl.textContent = `${Number(sensInput.value).toFixed(1)}x`;
  });
  sensInput.addEventListener('change', () => saveGlobalAndApi());

  bindMobileSafeTap(btnSaveApi, async () => {
    await saveGlobalAndApi();
    apiProbeBox.className = 'hp-status-banner hp-status-ok';
    apiProbeBox.textContent = '主力 API 配置已保存生效';
  });

  bindMobileSafeTap(btnFetchModels, async () => {
    await saveGlobalAndApi();
    btnFetchModels.disabled = true;
    apiProbeBox.className = 'hp-status-banner';
    apiProbeBox.textContent = '正在向主力 API 请求 /models 自动索引可用模型…';
    try {
      const res = await controller.indexApiModels();
      apiProbeBox.className = `hp-status-banner ${res.ok ? 'hp-status-ok' : 'hp-status-err'}`;
      apiProbeBox.textContent = res.message;
      if (res.ok && res.models.length > 0) {
        clear(selIndexedModels);
        selIndexedModels.appendChild(el('option', '', `-- 已索引 ${res.models.length} 个模型，点选填入 --`));
        for (const m of res.models) {
          const opt = document.createElement('option');
          opt.value = m;
          opt.textContent = m;
          selIndexedModels.appendChild(opt);
        }
        if (fldModelName.inp.value && res.models.includes(fldModelName.inp.value)) {
          selIndexedModels.value = fldModelName.inp.value;
        }
      }
    } finally {
      btnFetchModels.disabled = false;
    }
  });

  selIndexedModels.addEventListener('change', async () => {
    if (!selIndexedModels.value) return;
    fldModelName.inp.value = selIndexedModels.value;
    await saveGlobalAndApi();
  });

  bindMobileSafeTap(btnTestApi, async () => {
    await saveGlobalAndApi();
    btnTestApi.disabled = true;
    apiProbeBox.className = 'hp-status-banner';
    apiProbeBox.textContent = '正在发送最小探针测试连通性…';
    try {
      const res = await controller.probeApiConnection();
      apiProbeBox.className = `hp-status-banner ${res.ok ? 'hp-status-ok' : 'hp-status-err'}`;
      apiProbeBox.textContent = res.message;
    } finally {
      btnTestApi.disabled = false;
    }
  });

  controller.subscribe(() => {
    refreshHud();
  });

  refreshHud();
  return true;
}
