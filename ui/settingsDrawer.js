/**
 * @fileoverview HumanPulse 酒馆侧边栏扩展抽屉（#extensions_settings2）：
 * 提供总开关、显示/弹出复位悬浮窗按钮、内嵌式全角色手动参数调音台（支持滑块/±1/手输数字/单项🔒锁定/纯手动模式）、
 * 主力 API 自动索引模型配置与整库 JSON 备份还原。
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
import { computeInhibition, getAffectZone, getZoneLabel } from '../core/affectEngine.js';
import { getSTExtensionContainer } from '../adapters/stBridge.js';
import { forceOpenAndResetFloatingHud, mountFloatingHud } from './floatingHud.js';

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

/**
 * 幂等挂载酒馆侧栏设置抽屉（与悬浮窗双向实时同步）。
 * @param {Record<string, any>} controller
 */
export function mountSettingsDrawer(controller) {
  if (typeof document === 'undefined' || !controller) return false;
  mountFloatingHud(controller);

  if (document.getElementById('humanpulse-settings-root')) return true;
  const container = getSTExtensionContainer();
  if (!container) return false;

  const root = el('div', 'hp-root');
  root.id = 'humanpulse-settings-root';

  const drawer = el('div', 'inline-drawer');
  const header = el('div', 'inline-drawer-toggle inline-drawer-header');
  const titleWrap = el('div', 'hp-brand-wrap');
  titleWrap.appendChild(el('b', '', '💓 HumanPulse 心脉 · 动态情绪与表达引擎'));
  titleWrap.appendChild(el('span', 'hp-ver-pill', 'v1.1.0'));
  const icon = el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
  header.appendChild(titleWrap);
  header.appendChild(icon);

  const content = el('div', 'inline-drawer-content hp-drawer-body');
  if (typeof window !== 'undefined' && typeof window.jQuery === 'undefined') {
    header.addEventListener('click', () => content.classList.toggle('hp-hidden'));
  }

  // ==================== 1. 顶部快捷操作卡 ====================
  const topCard = el('div', 'hp-card');
  const makeSwitch = (labelText) => {
    const lbl = el('label', 'hp-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', labelText));
    return { lbl, chk };
  };
  const swMaster = makeSwitch('启用 HumanPulse 引擎');
  const swFloat = makeSwitch('显示屏幕悬浮情绪胶囊');
  const swAuto = makeSwitch('每轮对话后 AI 自动为在场角色调节参数（关闭即全局纯手动）');
  topCard.appendChild(swMaster.lbl);
  topCard.appendChild(swFloat.lbl);
  topCard.appendChild(swAuto.lbl);

  const btnOpenHud = el('button', 'hp-btn hp-btn-primary hp-btn-full', '🚀 立即弹出 / 复位角色独立情绪调音台悬浮窗');
  btnOpenHud.type = 'button';
  topCard.appendChild(btnOpenHud);

  const statusLine = el('div', 'hp-status-banner', 'HumanPulse 已就绪');
  topCard.appendChild(statusLine);
  content.appendChild(topCard);

  // ==================== 2. 内嵌式角色参数手动调音台（与悬浮窗实时同步） ====================
  const manualCard = el('div', 'hp-card');
  const manualHead = el('div', 'hp-row-between');
  manualHead.appendChild(el('div', 'hp-section-title', '🎛️ 角色参数手动调音台（滑块 / ±1 / 手输数字 / 单项锁定）'));
  const btnToggleManualFold = el('button', 'hp-btn', '展开/收起调音台');
  btnToggleManualFold.type = 'button';
  btnToggleManualFold.style.minHeight = '28px';
  btnToggleManualFold.style.padding = '2px 10px';
  btnToggleManualFold.style.fontSize = '11px';
  manualHead.appendChild(btnToggleManualFold);
  manualCard.appendChild(manualHead);

  const manualBody = el('div', 'hp-drawer-body');
  btnToggleManualFold.addEventListener('click', () => {
    manualBody.classList.toggle('hp-hidden');
  });

  // 角色选择与新建
  const charPickRow = el('div', 'hp-row-between');
  const selDrawerChar = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  selDrawerChar.style.flex = '1 1 180px';
  const btnSyncActiveChar = el('button', 'hp-btn', '↻ 同步当前角色');
  btnSyncActiveChar.type = 'button';
  charPickRow.appendChild(selDrawerChar);
  charPickRow.appendChild(btnSyncActiveChar);
  manualBody.appendChild(charPickRow);

  const quickNewRow = el('div', 'hp-row-between');
  const inpNewChar = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
  inpNewChar.type = 'text';
  inpNewChar.placeholder = '输入角色名可新建独立手动面板…';
  inpNewChar.style.flex = '1 1 160px';
  const btnCreateChar = el('button', 'hp-btn', '+ 新建角色');
  btnCreateChar.type = 'button';
  quickNewRow.appendChild(inpNewChar);
  quickNewRow.appendChild(btnCreateChar);
  manualBody.appendChild(quickNewRow);

  // 角色级纯手动控场栏
  const drawerManualBar = el('div', 'hp-manual-bar');
  const swCharPureManual = makeSwitch('🖐️ 对该角色开启「纯手动控场锁定」（冻结 AI 与时间自动增减）');
  drawerManualBar.appendChild(swCharPureManual.lbl);
  const drawerManualBtns = el('div', 'hp-btn-grid');
  const btnDrawerApplyNow = el('button', 'hp-btn hp-btn-primary', '⚡ 立即应用到下一句');
  btnDrawerApplyNow.type = 'button';
  const btnDrawerUnlockAll = el('button', 'hp-btn', '🔓 解除全部参数锁');
  btnDrawerUnlockAll.type = 'button';
  drawerManualBtns.appendChild(btnDrawerApplyNow);
  drawerManualBtns.appendChild(btnDrawerUnlockAll);
  drawerManualBar.appendChild(drawerManualBtns);
  manualBody.appendChild(drawerManualBar);

  // 12 维参数精细调节器
  /** @type {Record<string, { cardEl: HTMLElement, range: HTMLInputElement, num: HTMLInputElement, lockBtn: HTMLButtonElement, badge: HTMLElement, minusBtn: HTMLButtonElement, plusBtn: HTMLButtonElement }>} */
  const drawerAffectCtrls = {};
  for (const key of AFFECT_KEYS) {
    const spec = AFFECT_SPECS[key];
    const sc = el('div', 'hp-slider-card');
    const h = el('div', 'hp-slider-head');
    h.appendChild(el('span', 'hp-slider-name', `${spec.icon} ${spec.label}`));
    const right = el('span', 'hp-slider-right');
    const badge = el('span', 'hp-badge', '常态');
    const lockBtn = /** @type {HTMLButtonElement} */ (el('button', 'hp-lock-btn', '🔓'));
    lockBtn.type = 'button';
    lockBtn.title = '单独锁定/解锁此参数';
    const num = /** @type {HTMLInputElement} */ (el('input', 'hp-num-input'));
    num.type = 'number';
    num.min = String(spec.min);
    num.max = String(spec.max);
    num.step = '0.5';
    num.style.color = spec.color;
    right.appendChild(badge);
    right.appendChild(lockBtn);
    right.appendChild(num);
    h.appendChild(right);

    const stepRow = el('div', 'hp-manual-stepper');
    const minusBtn = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '-1'));
    minusBtn.type = 'button';
    const range = /** @type {HTMLInputElement} */ (el('input', 'hp-range'));
    range.type = 'range';
    range.min = String(spec.min);
    range.max = String(spec.max);
    range.step = '1';
    range.style.accentColor = spec.color;
    const plusBtn = /** @type {HTMLButtonElement} */ (el('button', 'hp-step-btn', '+1'));
    plusBtn.type = 'button';
    stepRow.appendChild(minusBtn);
    stepRow.appendChild(range);
    stepRow.appendChild(plusBtn);

    sc.appendChild(h);
    sc.appendChild(stepRow);
    manualBody.appendChild(sc);
    drawerAffectCtrls[key] = { cardEl: sc, range, num, lockBtn, badge, minusBtn, plusBtn };
  }

  // 可折叠 7 维人格基底手动调节
  const btnFoldTraits = el('button', 'hp-btn hp-btn-full', '🧬 展开 / 收起 7 维性格基底手动调节');
  btnFoldTraits.type = 'button';
  const drawerTraitsBox = el('div', 'hp-drawer-body hp-hidden');
  btnFoldTraits.addEventListener('click', () => drawerTraitsBox.classList.toggle('hp-hidden'));
  /** @type {Record<string, { range: HTMLInputElement, num: HTMLInputElement }>} */
  const drawerTraitCtrls = {};
  for (const tk of TRAIT_KEYS) {
    const ts = TRAIT_SPECS[tk];
    const sc = el('div', 'hp-slider-card');
    const h = el('div', 'hp-slider-head');
    h.appendChild(el('span', 'hp-slider-name', ts.label));
    const num = /** @type {HTMLInputElement} */ (el('input', 'hp-num-input'));
    num.type = 'number';
    num.min = '0';
    num.max = '100';
    num.step = '1';
    h.appendChild(num);
    const range = /** @type {HTMLInputElement} */ (el('input', 'hp-range'));
    range.type = 'range';
    range.min = '0';
    range.max = '100';
    range.step = '1';
    sc.appendChild(h);
    sc.appendChild(range);
    drawerTraitsBox.appendChild(sc);
    drawerTraitCtrls[tk] = { range, num };
  }
  manualBody.appendChild(btnFoldTraits);
  manualBody.appendChild(drawerTraitsBox);
  manualCard.appendChild(manualBody);
  content.appendChild(manualCard);

  // ==================== 3. API 配置卡（含 /models 自动索引） ====================
  const apiCard = el('div', 'hp-card');
  apiCard.appendChild(el('div', 'hp-section-title', '🔌 主力情绪推理 API（支持自动索引模型）'));

  const makeField = (labelText, ph, type = 'text') => {
    const f = el('div', 'hp-field');
    f.appendChild(el('label', 'hp-label', labelText));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'hp-input'));
    inp.type = type;
    inp.placeholder = ph;
    f.appendChild(inp);
    return { f, inp };
  };

  const fUrl = makeField('Base URL（需含 /v1）', 'https://api.openai.com/v1');
  const fKey = makeField('API Key', 'sk-...', 'password');
  apiCard.appendChild(fUrl.f);
  apiCard.appendChild(fKey.f);

  const btnIndex = el('button', 'hp-btn hp-btn-primary hp-btn-full', '🔍 自动索引可用模型名 (/models)');
  btnIndex.type = 'button';
  const probeMsg = el('div', 'hp-status-banner hp-hidden', '');
  apiCard.appendChild(btnIndex);
  apiCard.appendChild(probeMsg);

  const selWrap = el('div', 'hp-field');
  selWrap.appendChild(el('label', 'hp-label', '已索引模型列表（点选自动填入）'));
  const selModel = /** @type {HTMLSelectElement} */ (el('select', 'hp-select'));
  selModel.appendChild(el('option', '', '-- 点击上方按钮索引可用模型 --'));
  selWrap.appendChild(selModel);
  apiCard.appendChild(selWrap);

  const fModel = makeField('模型名称（支持点选或手填）', '例如：gemini-2.5-flash / deepseek-chat');
  apiCard.appendChild(fModel.f);

  const apiBtns = el('div', 'hp-btn-grid');
  const btnSave = el('button', 'hp-btn hp-btn-primary', '💾 保存设置');
  btnSave.type = 'button';
  const btnProbe = el('button', 'hp-btn', '⚡ 测试连通性');
  btnProbe.type = 'button';
  apiBtns.appendChild(btnSave);
  apiBtns.appendChild(btnProbe);
  apiCard.appendChild(apiBtns);
  content.appendChild(apiCard);

  // ==================== 4. 备份与还原卡 ====================
  const backupCard = el('div', 'hp-card');
  backupCard.appendChild(el('div', 'hp-section-title', '📦 全角色情绪档案备份与还原'));
  const backupBtns = el('div', 'hp-btn-grid');
  const btnExport = el('button', 'hp-btn', '导出整库 JSON');
  btnExport.type = 'button';
  const btnImport = el('button', 'hp-btn', '导入整库 JSON');
  btnImport.type = 'button';
  const fileInput = /** @type {HTMLInputElement} */ (el('input', 'hp-hidden'));
  fileInput.type = 'file';
  fileInput.accept = '.json,application/json';
  backupBtns.appendChild(btnExport);
  backupBtns.appendChild(btnImport);
  backupCard.appendChild(backupBtns);
  backupCard.appendChild(fileInput);
  content.appendChild(backupCard);

  drawer.appendChild(header);
  drawer.appendChild(content);
  root.appendChild(drawer);
  container.appendChild(root);

  // ==================== 状态与事件绑定 ====================
  /** @type {string | null} */
  let drawerCharKey = null;
  /** @type {any} */
  let currentDrawerState = null;

  const refreshDrawerManualPanel = async () => {
    const snap = controller.getRuntimeSnapshot();
    const settings = normalizeSettings(snap.settings);
    const chars = await controller.getAllCharacters();

    if (!drawerCharKey || !chars.some((c) => c.characterKey === drawerCharKey)) {
      drawerCharKey = snap.activeCharacterKey || (chars[0] ? chars[0].characterKey : null);
    }

    clear(selDrawerChar);
    if (chars.length === 0) {
      selDrawerChar.appendChild(el('option', '', '-- 暂无已建档角色，请在下方新建或打开聊天 --'));
    } else {
      for (const c of chars) {
        const opt = document.createElement('option');
        opt.value = c.characterKey;
        const tag = c.characterKey === snap.activeCharacterKey ? ' [当前对话]' : '';
        opt.textContent = `${c.characterName}${tag}`;
        selDrawerChar.appendChild(opt);
      }
      if (drawerCharKey) selDrawerChar.value = drawerCharKey;
    }

    const chosen = chars.find((c) => c.characterKey === drawerCharKey) || snap.activeState;
    if (!chosen) {
      currentDrawerState = null;
      return;
    }
    const st = normalizeCharacterState(chosen);
    currentDrawerState = st;
    const effDate = controller.getEffectiveDate(settings);
    const inhib = computeInhibition(st, effDate);
    const locks = st.manualLocks || { characterLocked: false, lockedAffectKeys: [] };
    const lockSet = new Set(Array.isArray(locks.lockedAffectKeys) ? locks.lockedAffectKeys : []);
    const allLocked = locks.characterLocked === true;

    swCharPureManual.chk.checked = allLocked;
    drawerManualBar.classList.toggle('hp-manual-bar-locked', allLocked || lockSet.size > 0);

    for (const k of AFFECT_KEYS) {
      const c = drawerAffectCtrls[k];
      const val = k === 'inhibition' ? inhib.inhibition : st.affect[k];
      const z = getAffectZone(k, val);
      const isLocked = allLocked || lockSet.has(k) || (k === 'inhibition' && inhib.breakdown.isOverridden);
      c.cardEl.classList.toggle('hp-slider-card-locked', isLocked);
      c.lockBtn.classList.toggle('hp-lock-btn-active', isLocked);
      c.lockBtn.textContent = isLocked ? '🔒已锁' : '🔓';
      c.badge.textContent = getZoneLabel(z);
      c.badge.className = `hp-badge ${z === 'extreme_high' || z === 'extreme_low' ? 'hp-badge-extreme' : z === 'elevated' ? 'hp-badge-elevated' : ''}`;
      if (document.activeElement !== c.range) c.range.value = String(Math.round(val));
      if (document.activeElement !== c.num) c.num.value = fmtScore(val);
    }

    for (const tk of TRAIT_KEYS) {
      const tc = drawerTraitCtrls[tk];
      if (document.activeElement !== tc.range) tc.range.value = String(Math.round(st.traits[tk]));
      if (document.activeElement !== tc.num) tc.num.value = fmtScore(st.traits[tk]);
    }
  };

  selDrawerChar.addEventListener('change', () => {
    drawerCharKey = selDrawerChar.value || null;
    refreshDrawerManualPanel();
  });

  btnSyncActiveChar.addEventListener('click', async () => {
    await controller.syncActiveCharacter();
    drawerCharKey = controller.getRuntimeSnapshot().activeCharacterKey || drawerCharKey;
    await refreshDrawerManualPanel();
  });

  btnCreateChar.addEventListener('click', async () => {
    const name = inpNewChar.value.trim();
    if (!name) return;
    const created = await controller.ensureCharacterProfile(name, name);
    inpNewChar.value = '';
    drawerCharKey = created.characterKey;
    await refreshDrawerManualPanel();
  });

  swCharPureManual.chk.addEventListener('change', async () => {
    if (!drawerCharKey) return;
    await controller.toggleCharacterManualMode(drawerCharKey, Boolean(swCharPureManual.chk.checked));
    await refreshDrawerManualPanel();
  });

  btnDrawerApplyNow.addEventListener('click', async () => {
    await controller.applyManualInjectionNow(drawerCharKey || undefined);
    await refreshDrawerManualPanel();
  });

  btnDrawerUnlockAll.addEventListener('click', async () => {
    if (!drawerCharKey) return;
    await controller.unlockAllAffectKeys(drawerCharKey);
    await refreshDrawerManualPanel();
  });

  for (const key of AFFECT_KEYS) {
    const c = drawerAffectCtrls[key];
    const spec = AFFECT_SPECS[key];
    const commitVal = async (rawVal) => {
      if (!drawerCharKey) return;
      const v = round1(clamp(rawVal, spec.min, spec.max, spec.defaultVal));
      await controller.setCharacterAffectValue(drawerCharKey, key, v);
    };
    c.range.addEventListener('change', () => commitVal(Number(c.range.value)));
    c.range.addEventListener('input', () => {
      c.num.value = c.range.value;
    });
    c.num.addEventListener('change', () => commitVal(Number(c.num.value)));
    c.minusBtn.addEventListener('click', () => {
      const base = currentDrawerState ? currentDrawerState.affect[key] : Number(c.num.value) || 0;
      commitVal(base - 1);
    });
    c.plusBtn.addEventListener('click', () => {
      const base = currentDrawerState ? currentDrawerState.affect[key] : Number(c.num.value) || 0;
      commitVal(base + 1);
    });
    c.lockBtn.addEventListener('click', async () => {
      if (!drawerCharKey) return;
      await controller.toggleAffectKeyLock(drawerCharKey, key);
      await refreshDrawerManualPanel();
    });
  }

  for (const tk of TRAIT_KEYS) {
    const tc = drawerTraitCtrls[tk];
    const commitTrait = async (rawVal) => {
      if (!drawerCharKey) return;
      const v = round1(clamp(rawVal, 0, 100, 50));
      await controller.updateCharacterFromUI(drawerCharKey, (draft) => {
        draft.traits[tk] = v;
        return draft;
      });
    };
    tc.range.addEventListener('input', () => {
      tc.num.value = tc.range.value;
    });
    tc.range.addEventListener('change', () => commitTrait(Number(tc.range.value)));
    tc.num.addEventListener('change', () => commitTrait(Number(tc.num.value)));
  }

  const persistFromDrawer = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swMaster.chk.checked);
    next.showFloatingHud = Boolean(swFloat.chk.checked);
    next.autoTuneOnMessage = Boolean(swAuto.chk.checked);
    next.api.baseUrl = fUrl.inp.value.trim();
    next.api.apiKey = fKey.inp.value.trim();
    next.api.model = fModel.inp.value.trim();
    await controller.updateSettings(next);
  };

  for (const c of [swMaster.chk, swFloat.chk, swAuto.chk]) {
    c.addEventListener('change', () => persistFromDrawer());
  }

  btnOpenHud.addEventListener('click', async () => {
    swFloat.chk.checked = true;
    await persistFromDrawer();
    mountFloatingHud(controller);
    await forceOpenAndResetFloatingHud();
  });

  btnSave.addEventListener('click', async () => {
    await persistFromDrawer();
    probeMsg.className = 'hp-status-banner hp-status-ok';
    probeMsg.textContent = '配置已保存';
  });

  btnIndex.addEventListener('click', async () => {
    await persistFromDrawer();
    btnIndex.disabled = true;
    probeMsg.className = 'hp-status-banner';
    probeMsg.textContent = '正在索引可用模型…';
    try {
      const res = await controller.indexApiModels();
      probeMsg.className = `hp-status-banner ${res.ok ? 'hp-status-ok' : 'hp-status-err'}`;
      probeMsg.textContent = res.message;
      if (res.ok && res.models.length > 0) {
        clear(selModel);
        selModel.appendChild(el('option', '', `-- 共 ${res.models.length} 个可用模型 --`));
        for (const m of res.models) {
          const o = document.createElement('option');
          o.value = m;
          o.textContent = m;
          selModel.appendChild(o);
        }
      }
    } finally {
      btnIndex.disabled = false;
    }
  });

  selModel.addEventListener('change', async () => {
    if (!selModel.value) return;
    fModel.inp.value = selModel.value;
    await persistFromDrawer();
  });

  btnProbe.addEventListener('click', async () => {
    await persistFromDrawer();
    btnProbe.disabled = true;
    probeMsg.className = 'hp-status-banner';
    probeMsg.textContent = '正在测试连接…';
    try {
      const res = await controller.probeApiConnection();
      probeMsg.className = `hp-status-banner ${res.ok ? 'hp-status-ok' : 'hp-status-err'}`;
      probeMsg.textContent = res.message;
    } finally {
      btnProbe.disabled = false;
    }
  });

  btnExport.addEventListener('click', async () => {
    const json = await controller.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `humanpulse_backup_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  btnImport.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    const text = await f.text();
    const res = await controller.importBackupJson(text);
    probeMsg.className = `hp-status-banner ${res.ok ? 'hp-status-ok' : 'hp-status-err'}`;
    probeMsg.textContent = res.ok ? `成功导入 ${res.count} 个角色档案` : `导入失败：${res.error}`;
  });

  let prevActive = controller.getRuntimeSnapshot().activeCharacterKey || null;
  const syncDrawer = (snap) => {
    const s = normalizeSettings(snap.settings);
    swMaster.chk.checked = s.enabled !== false;
    swFloat.chk.checked = s.showFloatingHud !== false;
    swAuto.chk.checked = s.autoTuneOnMessage !== false;
    if (document.activeElement !== fUrl.inp) fUrl.inp.value = s.api.baseUrl || '';
    if (document.activeElement !== fKey.inp) fKey.inp.value = s.api.apiKey || '';
    if (document.activeElement !== fModel.inp) fModel.inp.value = s.api.model || '';
    statusLine.textContent = snap.statusMessage || 'HumanPulse 已就绪';
    statusLine.classList.toggle('hp-status-err', Boolean(snap.lastError));
    if (snap.activeCharacterKey && snap.activeCharacterKey !== prevActive) {
      prevActive = snap.activeCharacterKey;
      drawerCharKey = snap.activeCharacterKey;
    }
    refreshDrawerManualPanel();
  };

  controller.subscribe(syncDrawer);
  syncDrawer(controller.getRuntimeSnapshot());
  return true;
}
