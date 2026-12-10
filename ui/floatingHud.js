/**
 * @fileoverview HumanPulse（心脉）流光毛玻璃悬浮胶囊与一角色一独立沙盒调音台。
 *
 * 特性：
 * 1. 视口级安全挂载：自动检测 `body` transform/filter 陷阱并回退 `document.documentElement`，全属性 `!important` 免疫任何主题覆盖与旧 CSS 缓存。
 * 2. 动态情绪光环：悬浮胶囊光点与发光边框随当前角色主导情绪实时变色，进入 `>=85 / <=14` 极端爆发区时触发呼吸脉冲。
 * 3. 多角色横向胶囊切换（一角色一面板）：随时查看和微调任意已建档角色的 12 维情绪，也可一键扫描添加当前对话新角色。
 * 4. 0ms 实时导演预览窗：拖动任一滑块哪怕 1 点，下方立即刷新定量表演指标、微表情锚点与极端接管横幅。
 */

import {
  AFFECT_KEYS,
  AFFECT_SPECS,
  TRAIT_KEYS,
  TRAIT_SPECS,
  clamp,
  createDefaultCharacterState,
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

function resolveViewportHost() {
  if (typeof document === 'undefined') return null;
  const body = document.body;
  const html = document.documentElement;
  if (!body) return html || null;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(body);
      const trapped =
        (cs.transform && cs.transform !== 'none') ||
        (cs.filter && cs.filter !== 'none') ||
        (cs.backdropFilter && cs.backdropFilter !== 'none') ||
        (cs.perspective && cs.perspective !== 'none') ||
        (cs.contain && cs.contain !== 'none');
      if (trapped && html) return html;
    } catch {
      // ignore
    }
  }
  return body;
}

/**
 * 供外部设置面板或魔法棒菜单强制复位并弹出悬浮沙盒。
 */
export async function forceOpenAndResetFloatingHud() {
  if (typeof externalOpenAndResetFn === 'function') {
    await externalOpenAndResetFn();
  }
}

/**
 * 幂等挂载 HumanPulse 流光悬浮胶囊与多角色情绪调音台。
 * @param {Record<string, any>} controller
 */
export function mountFloatingHud(controller) {
  const host = resolveViewportHost();
  if (typeof document === 'undefined' || !host || !controller) return false;
  if (document.querySelector('.hp-hud-root')) return true;

  const hudRoot = el('div', 'hp-hud-root');
  let posRight = 12;
  let posBottom = 104;

  const applyHudPos = (rightPx, bottomPx, visible = true) => {
    hudRoot.style.cssText =
      `position:fixed !important;right:${Math.round(rightPx)}px !important;bottom:${Math.round(bottomPx)}px !important;` +
      'top:auto !important;left:auto !important;width:auto !important;height:auto !important;' +
      'z-index:2147483642 !important;box-sizing:border-box !important;touch-action:none !important;' +
      'visibility:visible !important;opacity:1 !important;pointer-events:auto !important;transform:none !important;' +
      `display:${visible ? 'block' : 'none'} !important;`;
  };

  try {
    const rawPos = typeof localStorage !== 'undefined' ? localStorage.getItem('hp_hud_pos_v1') : null;
    if (rawPos && typeof window !== 'undefined' && window.innerWidth > 120 && window.innerHeight > 160) {
      const p = JSON.parse(rawPos);
      if (p && Number.isFinite(p.right) && Number.isFinite(p.bottom)) {
        posRight = clamp(p.right, 6, Math.max(6, window.innerWidth - 130), 12);
        posBottom = clamp(p.bottom, 64, Math.max(64, window.innerHeight - 80), 104);
      }
    }
  } catch {
    // ignore
  }
  applyHudPos(posRight, posBottom, true);

  // ==================== 1. 悬浮流光胶囊按钮 ====================
  const fab = el('div', 'hp-hud-fab');
  fab.setAttribute('role', 'button');
  fab.setAttribute('tabindex', '0');
  fab.setAttribute('aria-label', '打开 HumanPulse 心脉角色情绪调音台');

  const styleFab = (accentColor = '#a78bfa', isExtreme = false) => {
    fab.classList.toggle('hp-hud-fab-extreme', isExtreme);
    fab.style.cssText =
      'display:inline-flex !important;align-items:center !important;gap:7px !important;' +
      'min-height:42px !important;max-width:calc(100vw - 24px) !important;padding:7px 14px !important;' +
      `border-radius:999px !important;border:1.5px solid ${accentColor} !important;` +
      'background:linear-gradient(135deg,rgba(15,23,42,0.95),rgba(30,27,75,0.93)) !important;' +
      'color:#f8fafc !important;font-size:12px !important;font-weight:700 !important;cursor:pointer !important;' +
      `box-shadow:0 8px 24px rgba(0,0,0,0.65),0 0 14px ${accentColor}55 !important;` +
      'backdrop-filter:blur(12px) !important;user-select:none !important;white-space:nowrap !important;';
  };
  styleFab('#a78bfa', false);

  const fabOrb = el('span', '');
  fabOrb.style.cssText =
    'width:10px !important;height:10px !important;border-radius:50% !important;background:#a78bfa !important;flex-shrink:0 !important;display:inline-block !important;box-shadow:0 0 8px #a78bfa !important;';
  const fabText = el('span', '', '💓 心脉情绪面板');
  fabText.style.cssText = 'color:#f8fafc !important;font-size:12px !important;font-weight:700 !important;';
  fab.appendChild(fabOrb);
  fab.appendChild(fabText);

  // ==================== 2. 展开式毛玻璃情绪沙盒抽屉 ====================
  const drawer = el('div', 'hp-hud-drawer hp-hidden');
  const setDrawerOpen = (open) => {
    drawer.classList.toggle('hp-hidden', !open);
    drawer.style.cssText =
      'position:fixed !important;right:10px !important;bottom:154px !important;top:auto !important;left:auto !important;' +
      'width:min(410px,calc(100vw - 20px)) !important;max-height:min(76vh,660px) !important;' +
      'overflow-y:auto !important;overflow-x:hidden !important;padding:14px !important;border-radius:18px !important;' +
      'border:1px solid rgba(167,139,250,0.45) !important;' +
      'background:linear-gradient(165deg,rgba(11,15,29,0.97),rgba(23,20,52,0.97)) !important;' +
      'color:#e2e8f0 !important;box-shadow:0 18px 48px rgba(0,0,0,0.78),0 0 24px rgba(139,92,246,0.2) !important;' +
      'backdrop-filter:blur(18px) saturate(160%) !important;flex-direction:column !important;gap:10px !important;' +
      'z-index:2147483643 !important;box-sizing:border-box !important;' +
      `display:${open ? 'flex' : 'none'} !important;`;
  };
  setDrawerOpen(false);

  // 顶栏
  const header = el('div', 'hp-hud-header');
  const brand = el('div', 'hp-brand-wrap');
  brand.appendChild(el('span', 'hp-brand-title', '💓 HumanPulse 心脉调音台'));
  brand.appendChild(el('span', 'hp-ver-pill', 'v1.1.0'));
  const headerRight = el('div', 'hp-btn-row');
  const btnRefresh = el('button', 'hp-icon-btn', '↻');
  btnRefresh.type = 'button';
  btnRefresh.title = '同步酒馆当前活跃角色';
  const btnClose = el('button', 'hp-icon-btn', '×');
  btnClose.type = 'button';
  btnClose.title = '收起悬浮面板';
  headerRight.appendChild(btnRefresh);
  headerRight.appendChild(btnClose);
  header.appendChild(brand);
  header.appendChild(headerRight);
  drawer.appendChild(header);

  // 多角色横向胶囊切换条（一角色一面板）
  const charStripWrap = el('div', '');
  const charStripHead = el('div', 'hp-row-between');
  charStripHead.appendChild(el('span', 'hp-muted', '独立角色档案（点选切换角色，互不串联）'));
  const btnAddChar = el('button', 'hp-btn', '+ 扫描/新建角色');
  btnAddChar.type = 'button';
  btnAddChar.style.minHeight = '28px';
  btnAddChar.style.padding = '2px 9px';
  btnAddChar.style.fontSize = '11px';
  charStripHead.appendChild(btnAddChar);
  const charStrip = el('div', 'hp-char-strip');
  charStripWrap.appendChild(charStripHead);
  charStripWrap.appendChild(charStrip);
  drawer.appendChild(charStripWrap);

  // 手动新建在场角色迷你输入框（默认收起）
  const addCharBox = el('div', 'hp-card hp-hidden');
  const addCharInput = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
  addCharInput.type = 'text';
  addCharInput.placeholder = '输入故事中新出场的角色名字（如：美咲 / 学姐）';
  const addCharSelect = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  const addCharBtns = el('div', 'hp-btn-row');
  const btnConfirmAddChar = el('button', 'hp-btn hp-btn-primary', '创建该角色独立情绪面板');
  btnConfirmAddChar.type = 'button';
  const btnCancelAddChar = el('button', 'hp-btn', '取消');
  btnCancelAddChar.type = 'button';
  addCharBtns.appendChild(btnConfirmAddChar);
  addCharBtns.appendChild(btnCancelAddChar);
  addCharBox.appendChild(el('div', 'hp-label', '从酒馆角色库选择或直接手填新出场角色名：'));
  addCharBox.appendChild(addCharSelect);
  addCharBox.appendChild(addCharInput);
  addCharBox.appendChild(addCharBtns);
  drawer.appendChild(addCharBox);

  // 状态提示条
  const statusBanner = el('div', 'hp-status-banner', '心脉引擎已就绪');
  drawer.appendChild(statusBanner);

  // 3 大子视图导航 Tab
  const navTabs = el('div', 'hp-nav-tabs');
  const tabBtnMixer = el('button', 'hp-nav-btn hp-nav-btn-active', '🎛️ 情绪调音台');
  tabBtnMixer.type = 'button';
  const tabBtnLogs = el('button', 'hp-nav-btn', '🧬 AI脉搏 & 基底');
  tabBtnLogs.type = 'button';
  const tabBtnApi = el('button', 'hp-nav-btn', '⚡ 主力API设置');
  tabBtnApi.type = 'button';
  navTabs.appendChild(tabBtnMixer);
  navTabs.appendChild(tabBtnLogs);
  navTabs.appendChild(tabBtnApi);
  drawer.appendChild(navTabs);

  const panelMixer = el('div', 'hp-drawer-body');
  const panelLogs = el('div', 'hp-drawer-body hp-hidden');
  const panelApi = el('div', 'hp-drawer-body hp-hidden');
  drawer.appendChild(panelMixer);
  drawer.appendChild(panelLogs);
  drawer.appendChild(panelApi);

  const switchSubTab = (which) => {
    tabBtnMixer.classList.toggle('hp-nav-btn-active', which === 'mixer');
    tabBtnLogs.classList.toggle('hp-nav-btn-active', which === 'logs');
    tabBtnApi.classList.toggle('hp-nav-btn-active', which === 'api');
    panelMixer.classList.toggle('hp-hidden', which !== 'mixer');
    panelLogs.classList.toggle('hp-hidden', which !== 'logs');
    panelApi.classList.toggle('hp-hidden', which !== 'api');
  };
  tabBtnMixer.addEventListener('click', () => switchSubTab('mixer'));
  tabBtnLogs.addEventListener('click', () => switchSubTab('logs'));
  tabBtnApi.addEventListener('click', () => switchSubTab('api'));

  // ==================== 子视图 1：情绪调音台 & 0ms 实时导演预览 ====================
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
  const btnToggleRawPrompt = el('button', 'hp-btn', '查看完整注入块');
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
  btnToggleRawPrompt.addEventListener('click', () => {
    rawPromptBox.classList.toggle('hp-hidden');
  });
  panelMixer.appendChild(previewCard);

  // 手动调参与参数锁定控制台（支持随时手动微调、单参数🔒锁定或整角色纯手动控场）
  const manualBar = el('div', 'hp-manual-bar');
  const manualHead = el('div', 'hp-row-between');
  manualHead.appendChild(el('span', 'hp-section-title', '🖐️ 手动调参与参数锁定控制'));
  const manualModeBadge = el('span', 'hp-badge hp-badge-ok', '🤖 AI自动 + 可随时手调');
  manualHead.appendChild(manualModeBadge);
  manualBar.appendChild(manualHead);

  const manualModeSwitchWrap = el('label', 'hp-switch');
  const chkCharManualLock = /** @type {HTMLInputElement} */ (el('input'));
  chkCharManualLock.type = 'checkbox';
  manualModeSwitchWrap.appendChild(chkCharManualLock);
  manualModeSwitchWrap.appendChild(
    el('span', '', '开启「纯手动控场锁定」（冻结 AI 与时间自动增减，完全按手动数值演绎）'),
  );
  manualBar.appendChild(manualModeSwitchWrap);

  const manualBarBtns = el('div', 'hp-btn-grid');
  const btnApplyManualNow = el('button', 'hp-btn hp-btn-primary', '⚡ 立即应用手动参数到下一句');
  btnApplyManualNow.type = 'button';
  const btnUnlockAllLocks = el('button', 'hp-btn', '🔓 一键解除全部参数锁');
  btnUnlockAllLocks.type = 'button';
  manualBarBtns.appendChild(btnApplyManualNow);
  manualBarBtns.appendChild(btnUnlockAllLocks);
  manualBar.appendChild(manualBarBtns);
  manualBar.appendChild(
    el('div', 'hp-muted', '提示：直接拖滑块、点 ±1/±5 或点击右侧数字框手输精确值；点单项「🔓」可单独锁定该参数不被 AI 改写。'),
  );
  panelMixer.appendChild(manualBar);

  // 快捷情境模拟按钮组
  const quickCard = el('div', 'hp-card');
  quickCard.appendChild(el('div', 'hp-section-title', '⚡ 快捷情境与时空模拟'));
  const quickGrid = el('div', 'hp-btn-grid');
  const btnSim3Days = el('button', 'hp-btn', '⏳ 模拟分别 3 天（攒思念）');
  btnSim3Days.type = 'button';
  const btnSimNight = el('button', 'hp-btn', '🌙 切换深夜 02:00（降防线）');
  btnSimNight.type = 'button';
  const btnSimComfort = el('button', 'hp-btn', '🤍 真诚温柔哄劝（消委屈）');
  btnSimComfort.type = 'button';
  const btnSimResetMood = el('button', 'hp-btn hp-btn-danger', '🔄 情绪回归角色基准');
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

  // 12 维情绪滑块矩阵（带直接手输数字框、±1/±5 精确步进按钮、单参数独立锁定按钮）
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
      lockBtn.title = '点击锁定/解锁此参数（锁定后 AI 与时间不会自动改写此项）';

      const numInput = /** @type {HTMLInputElement} */ (el('input', 'hp-num-input'));
      numInput.type = 'number';
      numInput.min = String(spec.min);
      numInput.max = String(spec.max);
      numInput.step = '0.5';
      numInput.value = String(spec.defaultVal);
      numInput.style.color = spec.color;
      numInput.title = `直接输入精确点数 (${spec.min} ~ ${spec.max})`;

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

    if (grp.keys.includes('inhibition')) {
      const btnUnlockInhib = el('button', 'hp-btn hp-btn-full', '🔓 解除手动防线锁定（恢复随深夜/脆弱/怒气自动计算）');
      btnUnlockInhib.type = 'button';
      btnUnlockInhib.addEventListener('click', async () => {
        if (selectedCharKey) {
          await controller.toggleAffectKeyLock(selectedCharKey, 'inhibition', false);
          await refreshHud();
        } else {
          mutateSelectedCharacter((draft) => {
            draft.affect.inhibitionOverride = null;
          }, false);
        }
      });
      grpCard.appendChild(btnUnlockInhib);
    }

    panelMixer.appendChild(grpCard);
  }

  // ==================== 子视图 2：AI 自动调参时间轴 & 7 维性格基底 ====================
  const loreSyncCard = el('div', 'hp-card');
  loreSyncCard.appendChild(el('div', 'hp-section-title', '📖 角色卡与世界书自动建档'));
  loreSyncCard.appendChild(
    el('div', 'hp-muted', '新角色首次对话时自动读取角色卡与绑定世界书完善 7 维性格、作息与雷区；也可手动点击重读。'),
  );
  const btnBootstrapChar = el('button', 'hp-btn hp-btn-primary hp-btn-full', '✨ 从角色卡 / 世界书自动完善当前角色');
  btnBootstrapChar.type = 'button';
  loreSyncCard.appendChild(btnBootstrapChar);
  panelLogs.appendChild(loreSyncCard);

  const logsCard = el('div', 'hp-card');
  const logsHead = el('div', 'hp-row-between');
  logsHead.appendChild(el('span', 'hp-section-title', '📈 每轮 AI 自动调参脉搏日志'));
  const btnManualTuneNow = el('button', 'hp-btn', '⚡ 立即按最近对话调参一次');
  btnManualTuneNow.type = 'button';
  btnManualTuneNow.style.minHeight = '28px';
  btnManualTuneNow.style.fontSize = '11px';
  logsHead.appendChild(btnManualTuneNow);
  logsCard.appendChild(logsHead);
  const timelineBox = el('div', 'hp-timeline');
  logsCard.appendChild(timelineBox);
  panelLogs.appendChild(logsCard);

  const traitsCard = el('div', 'hp-card');
  traitsCard.appendChild(el('div', 'hp-section-title', '🧬 7 维角色性格基底（支持滑块、±1 微调或直接输入数字）'));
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

  const BASELINE_SPECS = [
    { key: 'valence', label: '稳态基准·愉悦度 (-60~60)', min: -60, max: 60 },
    { key: 'arousal', label: '稳态基准·唤醒度 (5~70)', min: 5, max: 70 },
    { key: 'energy', label: '稳态基准·精力 (30~100)', min: 30, max: 100 },
    { key: 'trust', label: '稳态基准·信任度 (10~95)', min: 10, max: 95 },
    { key: 'vulnerability', label: '稳态基准·脆弱度 (5~65)', min: 5, max: 65 },
  ];
  traitsCard.appendChild(el('div', 'hp-section-title', '⚓ 5 维个人情绪回落基准线（手动设定平静时的默认状态）'));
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

  // ==================== 子视图 3：单主力 API（支持 /models 自动索引）& 全局开关 ====================
  const globalCard = el('div', 'hp-card');
  globalCard.appendChild(el('div', 'hp-section-title', '⚙️ 全局运行与灵敏度控制'));

  const makeCheck = (text) => {
    const lbl = el('label', 'hp-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = makeCheck('启用 HumanPulse 情绪表演导演注入');
  const swAutoTune = makeCheck('每轮对话后 AI 自动为在场角色调节参数');
  const swAutoBoot = makeCheck('新角色出现时自动读取世界书初始化基底');
  const swShowHud = makeCheck('在屏幕显示此悬浮胶囊（关闭后仍可在扩展栏重新开启）');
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
  sensWrap.appendChild(el('div', 'hp-muted', '0.6x 更沉稳克制 ｜ 1.0x 标准真实 ｜ 1.4x 戏剧起伏更明显（仍受防极端阻尼保护）'));
  globalCard.appendChild(sensWrap);
  panelApi.appendChild(globalCard);

  const apiCard = el('div', 'hp-card');
  apiCard.appendChild(el('div', 'hp-section-title', '🔌 主力情绪推理 API（支持自动索引模型名）'));
  const fldBaseUrl = makeInputField('Base URL（OpenAI 兼容，末尾含 /v1）', 'https://api.openai.com/v1');
  const fldApiKey = makeInputField('API Key', 'sk-...');
  fldApiKey.inp.type = 'password';
  apiCard.appendChild(fldBaseUrl.f);
  apiCard.appendChild(fldApiKey.f);

  const btnFetchModels = el('button', 'hp-btn hp-btn-primary hp-btn-full', '🔍 自动索引可用模型列表 (/models)');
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

  const fldModelName = makeInputField('当前使用模型名称（可点选或手填）', '例如：gemini-2.5-flash / gpt-4o-mini / deepseek-chat');
  apiCard.appendChild(fldModelName.f);

  const apiBtnRow = el('div', 'hp-btn-grid');
  const btnSaveApi = el('button', 'hp-btn hp-btn-primary', '💾 保存 API 配置');
  btnSaveApi.type = 'button';
  const btnTestApi = el('button', 'hp-btn', '⚡ 测试连通性');
  btnTestApi.type = 'button';
  apiBtnRow.appendChild(btnSaveApi);
  apiBtnRow.appendChild(btnTestApi);
  apiCard.appendChild(apiBtnRow);
  panelApi.appendChild(apiCard);

  hudRoot.appendChild(drawer);
  hudRoot.appendChild(fab);
  host.appendChild(hudRoot);

  // 左下角酒馆魔法棒菜单双保险入口
  const ensureWandEntry = () => {
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !menu.querySelector('.hp-wand-entry')) {
      const item = el('div', 'list-group-item flex-container flexGap5 hp-wand-entry');
      item.style.cursor = 'pointer';
      item.appendChild(el('span', '', '💓'));
      item.appendChild(el('span', '', 'HumanPulse 心脉情绪调音台'));
      item.addEventListener('click', () => {
        if (typeof externalOpenAndResetFn === 'function') externalOpenAndResetFn();
      });
      menu.appendChild(item);
    }
  };
  ensureWandEntry();

  // ==================== 状态同步与实时 0ms 渲染逻辑 ====================
  let isOpen = false;
  /** @type {string | null} */
  let selectedCharKey = null;
  let draftCharState = createDefaultCharacterState({ characterName: '当前角色' });
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;

  const renderLiveDraft = (state, settings) => {
    const effDate = controller.getEffectiveDate(settings);
    const inhib = computeInhibition(state, effDate);
    if (state.affect.inhibitionOverride === null) {
      state.affect.inhibition = inhib.inhibition;
    }
    const preview = buildLivePreviewSummary(state, effDate);
    const dom = preview.dominant;

    // 英雄区
    heroCard.classList.toggle('hp-hero-extreme', dom.isExtreme);
    heroEmotionName.textContent = `${dom.icon} ${state.characterName} · ${dom.label}`;
    heroEmotionScore.textContent = `${fmtScore(dom.value)} 点`;
    heroZoneBadge.textContent = dom.zoneLabel;
    heroZoneBadge.className = `hp-badge ${dom.isExtreme ? 'hp-badge-extreme' : dom.zone === 'elevated' ? 'hp-badge-elevated' : ''}`;

    const stg = STAGE_NAMES[state.relationshipStage] || state.relationshipStage;
    heroStageBadge.textContent = `${stg} · 亲密 ${fmtScore(state.affect.intimacy)}`;
    heroInhibText.textContent = `🔒 理智防线 ${fmtScore(inhib.inhibition)}${inhib.breakdown.isOverridden ? ' (手动锁定)' : ''}`;
    heroInhibDetail.textContent =
      `基线 ${fmtScore(inhib.breakdown.baseGuard)} ｜ ${inhib.isLateNight ? '🌙深夜' : '☀️白天'} -${fmtScore(inhib.breakdown.circadianDiscount)}（窗口 ${inhib.sleepWindow}） ｜ 疲惫 -${fmtScore(inhib.breakdown.fatigueDiscount)} ｜ 脆弱 -${fmtScore(inhib.breakdown.vulnerabilityDiscount)} ｜ 怒气破防 -${fmtScore(inhib.breakdown.angerBreakDiscount)}`;

    // 0ms 实时导演指标与微表情预览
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

    // 同步手动锁定控制栏与 12 维滑块右侧手输框、锁定徽章、档位徽章
    const locks = state.manualLocks || { characterLocked: false, lockedAffectKeys: [] };
    const lockedSet = new Set(Array.isArray(locks.lockedAffectKeys) ? locks.lockedAffectKeys : []);
    const isCharLocked = locks.characterLocked === true;
    chkCharManualLock.checked = isCharLocked;
    manualBar.classList.toggle('hp-manual-bar-locked', isCharLocked || lockedSet.size > 0);
    if (isCharLocked) {
      manualModeBadge.textContent = '🔒 纯手动控场锁定中';
      manualModeBadge.className = 'hp-badge hp-badge-elevated';
    } else if (lockedSet.size > 0) {
      manualModeBadge.textContent = `🖐️ 已单独锁 ${lockedSet.size} 项 + AI协同`;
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

    // 同步模拟时钟状态
    const hh = String(effDate.getHours()).padStart(2, '0');
    const mm = String(effDate.getMinutes()).padStart(2, '0');
    chkSimTime.checked = settings.enableTimeOverride === true;
    simTimeText.textContent = settings.enableTimeOverride ? `模拟时钟 ${hh}:${mm}` : `真实时钟 ${hh}:${mm}`;
    selSimHour.value = String(effDate.getHours());
  };

  const syncFormInputs = (state, settings) => {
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

    // 渲染时间轴
    clear(timelineBox);
    const logs = Array.isArray(state.history) ? state.history.slice().reverse() : [];
    if (logs.length === 0) {
      timelineBox.appendChild(el('div', 'hp-muted', '暂无调参记录（发送对话后 AI 将自动记录每轮情绪变化与原因）'));
    } else {
      for (const item of logs.slice(0, 15)) {
        const box = el('div', 'hp-log-item');
        const t = new Date(item.timestamp);
        const timeStr = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
        const srcTag = item.source === 'ai' ? '🤖 AI自动' : item.source === 'local' ? '⚡ 本地估算' : item.source === 'time' ? '⏳ 时间演化' : '🖐️ 手动沙盒';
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

    // 全局设置与 API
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
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);
    mutator(draftCharState);
    renderLiveDraft(draftCharState, settings);

    const targetKey = selectedCharKey;
    if (!targetKey) return;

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
    hudRoot.classList.toggle('hp-hidden', !visible);
    applyHudPos(posRight, posBottom, visible);
    if (!visible) {
      isOpen = false;
      setDrawerOpen(false);
      return;
    }

    // 刷新悬浮胶囊（始终展示当前活跃角色主导情绪与色环）
    if (snap.activeState) {
      const dom = computeDominantEmotion(snap.activeState);
      fabText.textContent = `${dom.icon} ${snap.activeState.characterName} · ${dom.label} ${fmtScore(dom.value)}`;
      fabOrb.style.setProperty('background', dom.color, 'important');
      fabOrb.style.setProperty('box-shadow', `0 0 9px ${dom.color}`, 'important');
      styleFab(dom.color, dom.isExtreme);
    } else {
      fabText.textContent = '💓 心脉情绪面板';
      styleFab('#a78bfa', false);
    }

    statusBanner.textContent = snap.statusMessage || '心脉引擎已就绪';
    statusBanner.classList.toggle('hp-status-err', Boolean(snap.lastError));

    if (!isOpen) return;

    // 渲染全部已建档角色横向切换胶囊
    const allChars = await controller.getAllCharacters();
    clear(charStrip);
    const activeKey = snap.activeCharacterKey || null;
    if (!selectedCharKey || !allChars.some((c) => c.characterKey === selectedCharKey)) {
      selectedCharKey = activeKey || (allChars[0] ? allChars[0].characterKey : null);
    }

    if (allChars.length === 0) {
      charStrip.appendChild(el('span', 'hp-muted', '暂无已建档角色（打开聊天或点右上「+扫描/新建角色」）'));
    } else {
      for (const c of allChars) {
        const d = computeDominantEmotion(c);
        const isCurrent = c.characterKey === activeKey;
        const isSel = c.characterKey === selectedCharKey;
        const chip = el(
          'button',
          `hp-char-chip${isSel ? ' hp-char-chip-active' : ''}`,
          `${d.icon} ${c.characterName}${isCurrent ? ' [当前]' : ''} · ${fmtScore(d.value)}`,
        );
        chip.type = 'button';
        chip.addEventListener('click', () => {
          selectedCharKey = c.characterKey;
          refreshHud();
        });
        charStrip.appendChild(chip);
      }
    }

    const found = allChars.find((c) => c.characterKey === selectedCharKey);
    draftCharState = found
      ? normalizeCharacterState(found)
      : snap.activeState
        ? normalizeCharacterState(snap.activeState)
        : createDefaultCharacterState({ characterName: '预览沙盒' });

    renderLiveDraft(draftCharState, settings);
    syncFormInputs(draftCharState, settings);
  };

  // ==================== 交互事件绑定 ====================
  // 触摸/鼠标自由拖拽悬浮球
  let startX = 0;
  let startY = 0;
  let origRight = 12;
  let origBottom = 104;
  let dragged = false;

  fab.addEventListener('pointerdown', (e) => {
    dragged = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = hudRoot.getBoundingClientRect();
    origRight = Math.max(6, window.innerWidth - rect.right);
    origBottom = Math.max(64, window.innerHeight - rect.bottom);

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) dragged = true;
      if (!dragged) return;
      posRight = Math.round(clamp(origRight - dx, 6, Math.max(6, window.innerWidth - 110), 12));
      posBottom = Math.round(clamp(origBottom - dy, 64, Math.max(64, window.innerHeight - 75), 104));
      applyHudPos(posRight, posBottom, true);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (dragged) {
        try {
          localStorage.setItem('hp_hud_pos_v1', JSON.stringify({ right: posRight, bottom: posBottom }));
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  externalOpenAndResetFn = async () => {
    posRight = 12;
    posBottom = 104;
    try {
      localStorage.removeItem('hp_hud_pos_v1');
    } catch {
      // ignore
    }
    applyHudPos(posRight, posBottom, true);
    isOpen = true;
    setDrawerOpen(true);
    await controller.syncActiveCharacter();
    selectedCharKey = controller.getRuntimeSnapshot().activeCharacterKey || selectedCharKey;
    await refreshHud();
  };

  fab.addEventListener('click', async () => {
    if (dragged) {
      dragged = false;
      return;
    }
    isOpen = !isOpen;
    setDrawerOpen(isOpen);
    if (isOpen) {
      await controller.syncActiveCharacter();
      selectedCharKey = controller.getRuntimeSnapshot().activeCharacterKey || selectedCharKey;
      await refreshHud();
    }
  });

  btnClose.addEventListener('click', () => {
    isOpen = false;
    setDrawerOpen(false);
  });

  btnRefresh.addEventListener('click', async () => {
    await controller.syncActiveCharacter();
    selectedCharKey = controller.getRuntimeSnapshot().activeCharacterKey || selectedCharKey;
    await refreshHud();
  });

  // 扫描/新建在场角色
  btnAddChar.addEventListener('click', () => {
    const hidden = addCharBox.classList.toggle('hp-hidden');
    if (!hidden) {
      clear(addCharSelect);
      addCharSelect.appendChild(el('option', '', '-- 可选：从酒馆角色卡列表导入 --'));
      for (const c of controller.getKnownSTCharacters()) {
        const opt = document.createElement('option');
        opt.value = c.characterKey;
        opt.dataset.name = c.characterName;
        opt.textContent = `${c.characterName} (${c.characterId})`;
        addCharSelect.appendChild(opt);
      }
      addCharInput.focus();
    }
  });
  addCharSelect.addEventListener('change', () => {
    const opt = addCharSelect.selectedOptions?.[0];
    if (opt && opt.dataset.name) {
      addCharInput.value = opt.dataset.name;
    }
  });
  btnCancelAddChar.addEventListener('click', () => addCharBox.classList.add('hp-hidden'));
  btnConfirmAddChar.addEventListener('click', async () => {
    const typedName = addCharInput.value.trim();
    const chosenKey = addCharSelect.value || typedName;
    if (!typedName && !chosenKey) return;
    const created = await controller.ensureCharacterProfile(chosenKey, typedName || chosenKey);
    addCharInput.value = '';
    addCharBox.classList.add('hp-hidden');
    selectedCharKey = created.characterKey;
    await refreshHud();
  });

  // 手动控场锁定栏事件
  chkCharManualLock.addEventListener('change', async () => {
    if (!selectedCharKey) return;
    await controller.toggleCharacterManualMode(selectedCharKey, Boolean(chkCharManualLock.checked));
    await refreshHud();
  });

  btnApplyManualNow.addEventListener('click', async () => {
    await controller.applyManualInjectionNow(selectedCharKey || undefined);
    await refreshHud();
  });

  btnUnlockAllLocks.addEventListener('click', async () => {
    if (!selectedCharKey) return;
    await controller.unlockAllAffectKeys(selectedCharKey);
    await refreshHud();
  });

  // 12 维情绪手动调节（滑块拖动 + 直接手输数字 + ±1/±5 精确步进 + 单参数独立🔒锁定）
  const applyManualAffectVal = (key, rawVal, debounceSave = true) => {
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
      btn.addEventListener('click', () => {
        const cur =
          key === 'inhibition' && draftCharState.affect.inhibitionOverride !== null
            ? draftCharState.affect.inhibitionOverride
            : draftCharState.affect[key];
        applyManualAffectVal(key, cur + delta, true);
      });
    }
    ctrl.lockBtn.addEventListener('click', async () => {
      if (!selectedCharKey) return;
      const locks = draftCharState.manualLocks || { characterLocked: false, lockedAffectKeys: [] };
      const curLocked =
        locks.lockedAffectKeys.includes(key) ||
        (key === 'inhibition' && draftCharState.affect.inhibitionOverride !== null);
      await controller.toggleAffectKeyLock(selectedCharKey, key, !curLocked);
      await refreshHud();
    });
  }

  // 快捷情境模拟
  btnSim3Days.addEventListener('click', async () => {
    if (!selectedCharKey) return;
    await controller.simulateSeparationHours(selectedCharKey, 72);
    await refreshHud();
  });
  btnSimNight.addEventListener('click', async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enableTimeOverride = true;
    const d = new Date();
    d.setHours(2, 0, 0, 0);
    next.simulatedTimeMs = d.getTime();
    await controller.updateSettings(next);
    await refreshHud();
  });
  btnSimComfort.addEventListener('click', async () => {
    if (!selectedCharKey) return;
    await controller.applyManualScenario(
      selectedCharKey,
      { valence: 14, grievance: -15, anger: -16, vulnerability: 12, trust: 3 },
      '沙盒模拟：真诚温柔哄劝与安抚',
      { isSincereComfort: true },
    );
    await refreshHud();
  });
  btnSimResetMood.addEventListener('click', async () => {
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

  // 7 维性格与 5 维情绪基准线手动调节
  const applyManualTraitVal = (k, rawVal, debounceSave = true) => {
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
    tc.input.addEventListener('input', () => {
      applyManualTraitVal(k, Number(tc.input.value), true);
    });
    tc.numInput.addEventListener('change', () => {
      applyManualTraitVal(k, Number(tc.numInput.value), false);
    });
    for (const { btn, delta } of tc.stepBtns) {
      btn.addEventListener('click', () => {
        applyManualTraitVal(k, draftCharState.traits[k] + delta, true);
      });
    }
  }

  for (const b of BASELINE_SPECS) {
    const bInp = baselineInputs[b.key];
    bInp.addEventListener('change', () => {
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

  btnBootstrapChar.addEventListener('click', async () => {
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

  btnManualTuneNow.addEventListener('click', async () => {
    btnManualTuneNow.disabled = true;
    statusBanner.textContent = '正在调用调参引擎分析最新一轮对话…';
    try {
      await controller.runAutoTuneForRecentChat();
      await refreshHud();
    } finally {
      btnManualTuneNow.disabled = false;
    }
  });

  // 全局与主力 API 事件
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

  btnSaveApi.addEventListener('click', async () => {
    await saveGlobalAndApi();
    apiProbeBox.className = 'hp-status-banner hp-status-ok';
    apiProbeBox.textContent = '主力 API 配置已保存生效';
  });

  btnFetchModels.addEventListener('click', async () => {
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

  btnTestApi.addEventListener('click', async () => {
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

  // 角色切换自动跟随
  let prevActiveKey = controller.getRuntimeSnapshot().activeCharacterKey || null;
  controller.subscribe((snap) => {
    if (snap.activeCharacterKey && snap.activeCharacterKey !== prevActiveKey) {
      prevActiveKey = snap.activeCharacterKey;
      selectedCharKey = snap.activeCharacterKey;
    }
    refreshHud();
  });

  refreshHud();
  return true;
}
