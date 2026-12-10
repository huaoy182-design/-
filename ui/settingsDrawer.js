/**
 * @fileoverview PsycheAtlas 酒馆扩展栏自控折叠抽屉（#extensions_settings2）。
 * 不依赖酒馆 jQuery .inline-drawer-toggle 动态绑定，手机端点击 100% 稳定展开。
 */

import { normalizeSettings } from '../core/schema.js';
import { getSTExtensionContainer } from '../adapters/stBridge.js';
import { forceOpenAndResetModal, mountFloatingModal } from './floatingModal.js';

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

export function mountSettingsDrawer(controller) {
  if (typeof document === 'undefined' || !controller) return false;
  mountFloatingModal(controller);

  if (document.getElementById('psycheatlas-settings-root')) return true;
  const container = getSTExtensionContainer();
  if (!container) return false;

  const root = el('div', 'pa-root');
  root.id = 'psycheatlas-settings-root';

  const drawer = el('div', 'pa-ext-drawer');
  const header = el('div', 'pa-ext-header');
  const titleWrap = el('div', 'pa-brand-wrap');
  titleWrap.appendChild(el('b', '', '🧠 PsycheAtlas 心象图谱 · 五层心理学引擎'));
  titleWrap.appendChild(el('span', 'pa-ver-pill', 'v1.0.0'));
  const chevron = el('span', 'pa-mono', '▾');
  header.appendChild(titleWrap);
  header.appendChild(chevron);

  const content = el('div', 'pa-ext-body');
  let expanded = true;
  const syncExpand = () => {
    content.classList.toggle('pa-hidden', !expanded);
    chevron.textContent = expanded ? '▾' : '▸';
  };
  syncExpand();
  bindMobileSafeTap(header, () => {
    expanded = !expanded;
    syncExpand();
  });

  const topCard = el('div', 'pa-card');
  const btnOpenModal = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🚀 打开心象图谱角色弹窗（录入角色 / 查看五层画像）')
  );
  btnOpenModal.type = 'button';
  topCard.appendChild(btnOpenModal);

  const makeSwitch = (text) => {
    const lbl = el('label', 'pa-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = makeSwitch('启用 PsycheAtlas 五层心理导演注入');
  const swHud = makeSwitch('显示屏幕悬浮心象胶囊按钮');
  const swAutoEval = makeSwitch('每轮对话后 AI 自动评估事件线索与 LOTS 证据');
  const swAutoEnroll = makeSwitch('新角色在对话中出现时自动录入并抽取五层画像');
  topCard.appendChild(swEnabled.lbl);
  topCard.appendChild(swHud.lbl);
  topCard.appendChild(swAutoEval.lbl);
  topCard.appendChild(swAutoEnroll.lbl);

  const statusLine = el('div', 'pa-status-banner', 'PsycheAtlas 已就绪（初始角色名录为空）');
  topCard.appendChild(statusLine);
  content.appendChild(topCard);

  const apiCard = el('div', 'pa-card');
  apiCard.appendChild(el('div', 'pa-section-title', '🔌 主力心理学推理 API（支持 /models 自动索引）'));
  const makeField = (labelText, ph, type = 'text') => {
    const f = el('div', 'pa-field');
    f.appendChild(el('label', 'pa-label', labelText));
    const inp = /** @type {HTMLInputElement} */ (el('input', 'pa-input'));
    inp.type = type;
    inp.placeholder = ph;
    f.appendChild(inp);
    return { f, inp };
  };
  const fUrl = makeField('Base URL（末尾含 /v1）', 'https://api.openai.com/v1');
  const fKey = makeField('API Key', 'sk-...', 'password');
  apiCard.appendChild(fUrl.f);
  apiCard.appendChild(fKey.f);

  const btnIndex = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '🔍 自动索引可用模型名 (/models)')
  );
  btnIndex.type = 'button';
  const probeMsg = el('div', 'pa-status-banner pa-hidden', '');
  apiCard.appendChild(btnIndex);
  apiCard.appendChild(probeMsg);

  const selWrap = el('div', 'pa-field');
  selWrap.appendChild(el('label', 'pa-label', '已索引模型列表（点选填入）'));
  const selModel = /** @type {HTMLSelectElement} */ (el('select', 'pa-select'));
  selModel.appendChild(el('option', '', '-- 点击上方按钮自动索引模型 --'));
  selWrap.appendChild(selModel);
  apiCard.appendChild(selWrap);

  const fModel = makeField('模型名称（点选或手填）', '例如：gemini-2.5-flash / deepseek-chat');
  apiCard.appendChild(fModel.f);

  const apiBtns = el('div', 'pa-btn-grid');
  const btnSave = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn pa-btn-primary', '💾 保存配置'));
  btnSave.type = 'button';
  const btnProbe = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '⚡ 测试连通性'));
  btnProbe.type = 'button';
  apiBtns.appendChild(btnSave);
  apiBtns.appendChild(btnProbe);
  apiCard.appendChild(apiBtns);
  content.appendChild(apiCard);

  const backupCard = el('div', 'pa-card');
  backupCard.appendChild(el('div', 'pa-section-title', '📦 全角色五层档案 JSON 备份与还原'));
  const backupBtns = el('div', 'pa-btn-grid');
  const btnExport = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '导出整库 JSON'));
  btnExport.type = 'button';
  const btnImport = /** @type {HTMLButtonElement} */ (el('button', 'pa-btn', '导入整库 JSON'));
  btnImport.type = 'button';
  const fileInput = /** @type {HTMLInputElement} */ (el('input', 'pa-hidden'));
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

  const persist = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swEnabled.chk.checked);
    next.showFloatingHud = Boolean(swHud.chk.checked);
    next.autoEvaluateOnMessage = Boolean(swAutoEval.chk.checked);
    next.autoEnrollOnChat = Boolean(swAutoEnroll.chk.checked);
    next.api.baseUrl = fUrl.inp.value.trim();
    next.api.apiKey = fKey.inp.value.trim();
    next.api.model = fModel.inp.value.trim();
    await controller.updateSettings(next);
  };

  for (const c of [swEnabled.chk, swHud.chk, swAutoEval.chk, swAutoEnroll.chk]) {
    c.addEventListener('change', () => persist());
  }

  bindMobileSafeTap(btnOpenModal, async () => {
    swHud.chk.checked = true;
    await persist();
    mountFloatingModal(controller);
    await forceOpenAndResetModal();
  });

  bindMobileSafeTap(btnSave, async () => {
    await persist();
    probeMsg.className = 'pa-status-banner pa-status-ok';
    probeMsg.textContent = '配置已保存';
  });

  bindMobileSafeTap(btnIndex, async () => {
    await persist();
    btnIndex.disabled = true;
    probeMsg.className = 'pa-status-banner';
    probeMsg.textContent = '正在索引可用模型…';
    try {
      const res = await controller.indexApiModels();
      probeMsg.className = `pa-status-banner ${res.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      probeMsg.textContent = res.message;
      if (res.ok && res.models.length > 0) {
        clear(selModel);
        selModel.appendChild(el('option', '', `-- 共 ${res.models.length} 个可用模型 --`));
        for (const m of res.models) {
          const opt = document.createElement('option');
          opt.value = m;
          opt.textContent = m;
          selModel.appendChild(opt);
        }
      }
    } finally {
      btnIndex.disabled = false;
    }
  });

  selModel.addEventListener('change', async () => {
    if (!selModel.value) return;
    fModel.inp.value = selModel.value;
    await persist();
  });

  bindMobileSafeTap(btnProbe, async () => {
    await persist();
    btnProbe.disabled = true;
    probeMsg.className = 'pa-status-banner';
    probeMsg.textContent = '正在测试连接…';
    try {
      const res = await controller.probeApiConnection();
      probeMsg.className = `pa-status-banner ${res.ok ? 'pa-status-ok' : 'pa-status-err'}`;
      probeMsg.textContent = res.message;
    } finally {
      btnProbe.disabled = false;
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
    const text = await f.text();
    const res = await controller.importBackupJson(text);
    probeMsg.className = `pa-status-banner ${res.ok ? 'pa-status-ok' : 'pa-status-err'}`;
    probeMsg.textContent = res.ok ? `成功导入 ${res.count} 个角色档案` : `导入失败：${res.error}`;
  });

  const syncDrawer = (snap) => {
    const s = normalizeSettings(snap.settings);
    swEnabled.chk.checked = s.enabled !== false;
    swHud.chk.checked = s.showFloatingHud !== false;
    swAutoEval.chk.checked = s.autoEvaluateOnMessage !== false;
    swAutoEnroll.chk.checked = s.autoEnrollOnChat !== false;
    if (document.activeElement !== fUrl.inp) fUrl.inp.value = s.api.baseUrl || '';
    if (document.activeElement !== fKey.inp) fKey.inp.value = s.api.apiKey || '';
    if (document.activeElement !== fModel.inp) fModel.inp.value = s.api.model || '';
    statusLine.textContent = snap.statusMessage || 'PsycheAtlas 已就绪';
    statusLine.classList.toggle('pa-status-err', Boolean(snap.lastError));
  };

  controller.subscribe(syncDrawer);
  syncDrawer(controller.getRuntimeSnapshot());
  return true;
}
