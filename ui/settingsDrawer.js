/**
 * @fileoverview HumanPulse 酒馆侧边栏扩展抽屉（#extensions_settings2）：
 * 提供总开关、显示/弹出复位悬浮窗按钮、主力 API 自动索引模型配置与整库 JSON 备份还原。
 */

import { normalizeSettings } from '../core/schema.js';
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

/**
 * 幂等挂载酒馆侧栏设置抽屉。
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
  titleWrap.appendChild(el('span', 'hp-ver-pill', 'v1.0.0'));
  const icon = el('div', 'inline-drawer-icon fa-solid fa-circle-chevron-down down');
  header.appendChild(titleWrap);
  header.appendChild(icon);

  const content = el('div', 'inline-drawer-content hp-drawer-body');
  if (typeof window !== 'undefined' && typeof window.jQuery === 'undefined') {
    header.addEventListener('click', () => content.classList.toggle('hp-hidden'));
  }

  // 顶部快捷操作卡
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
  const swAuto = makeSwitch('每轮对话后 AI 自动为在场角色调节参数');
  topCard.appendChild(swMaster.lbl);
  topCard.appendChild(swFloat.lbl);
  topCard.appendChild(swAuto.lbl);

  const btnOpenHud = el('button', 'hp-btn hp-btn-primary hp-btn-full', '🚀 立即弹出 / 复位角色独立情绪调音台悬浮窗');
  btnOpenHud.type = 'button';
  topCard.appendChild(btnOpenHud);

  const statusLine = el('div', 'hp-status-banner', 'HumanPulse 已就绪');
  topCard.appendChild(statusLine);
  content.appendChild(topCard);

  // API 配置卡（含 /models 自动索引）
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

  // 备份与还原卡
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
  };

  controller.subscribe(syncDrawer);
  syncDrawer(controller.getRuntimeSnapshot());
  return true;
}
