/**
 * @fileoverview HumanPulse v1.2.0 酒馆侧边栏扩展抽屉（#extensions_settings2）：
 * 采用完全自控折叠逻辑（不依赖酒馆 jQuery 延迟绑定，手机端点击 100% 稳定展开），
 * 提供一键打开全屏居中角色弹窗、全局开关、主力 API 自动索引模型名与整库 JSON 备份还原。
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

  // 自控折叠容器（不依赖酒馆 .inline-drawer-toggle 动态绑定，杜绝手机端打不开抽屉）
  const drawer = el('div', 'hp-ext-drawer');
  const header = el('div', 'hp-ext-header');
  const titleWrap = el('div', 'hp-brand-wrap');
  titleWrap.appendChild(el('b', '', '💓 HumanPulse 心脉 · 动态情绪引擎'));
  titleWrap.appendChild(el('span', 'hp-ver-pill', 'v1.2.0'));
  const chevron = el('span', 'hp-mono', '▾');
  header.appendChild(titleWrap);
  header.appendChild(chevron);

  const content = el('div', 'hp-ext-body');
  let expanded = true;
  const syncExpand = () => {
    content.classList.toggle('hp-hidden', !expanded);
    chevron.textContent = expanded ? '▾' : '▸';
  };
  syncExpand();
  bindMobileSafeTap(header, () => {
    expanded = !expanded;
    syncExpand();
  });

  // 1. 顶部快捷弹出与总开关卡
  const topCard = el('div', 'hp-card');
  const btnOpenHud = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary hp-btn-full', '🚀 打开心脉角色弹窗（查看/录入角色与调整属性）')
  );
  btnOpenHud.type = 'button';
  topCard.appendChild(btnOpenHud);

  const makeSwitch = (labelText) => {
    const lbl = el('label', 'hp-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', labelText));
    return { lbl, chk };
  };
  const swMaster = makeSwitch('启用 HumanPulse 引擎');
  const swFloat = makeSwitch('显示屏幕悬浮情绪胶囊按钮');
  const swAuto = makeSwitch('每轮对话后 AI 自动为在场已录入角色调节参数');
  const swAutoBoot = makeSwitch('新角色在对话出现时自动录入并读取世界书');
  topCard.appendChild(swMaster.lbl);
  topCard.appendChild(swFloat.lbl);
  topCard.appendChild(swAuto.lbl);
  topCard.appendChild(swAutoBoot.lbl);

  const statusLine = el('div', 'hp-status-banner', 'HumanPulse 已就绪（初始角色面板为空，点击上方按钮录入角色）');
  topCard.appendChild(statusLine);
  content.appendChild(topCard);

  // 2. 主力 API 配置卡（支持 /models 自动索引）
  const apiCard = el('div', 'hp-card');
  apiCard.appendChild(el('div', 'hp-section-title', '🔌 主力情绪推理 API（支持自动索引模型名）'));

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

  const btnIndex = /** @type {HTMLButtonElement} */ (
    el('button', 'hp-btn hp-btn-primary hp-btn-full', '🔍 自动索引可用模型名 (/models)')
  );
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
  const btnSave = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn hp-btn-primary', '💾 保存设置'));
  btnSave.type = 'button';
  const btnProbe = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '⚡ 测试连通性'));
  btnProbe.type = 'button';
  apiBtns.appendChild(btnSave);
  apiBtns.appendChild(btnProbe);
  apiCard.appendChild(apiBtns);
  content.appendChild(apiCard);

  // 3. 备份与还原卡
  const backupCard = el('div', 'hp-card');
  backupCard.appendChild(el('div', 'hp-section-title', '📦 全角色情绪档案备份与还原'));
  const backupBtns = el('div', 'hp-btn-grid');
  const btnExport = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '导出整库 JSON'));
  btnExport.type = 'button';
  const btnImport = /** @type {HTMLButtonElement} */ (el('button', 'hp-btn', '导入整库 JSON'));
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
    next.autoBootstrapFromWorldInfo = Boolean(swAutoBoot.chk.checked);
    next.api.baseUrl = fUrl.inp.value.trim();
    next.api.apiKey = fKey.inp.value.trim();
    next.api.model = fModel.inp.value.trim();
    await controller.updateSettings(next);
  };

  for (const c of [swMaster.chk, swFloat.chk, swAuto.chk, swAutoBoot.chk]) {
    c.addEventListener('change', () => persistFromDrawer());
  }

  bindMobileSafeTap(btnOpenHud, async () => {
    swFloat.chk.checked = true;
    await persistFromDrawer();
    mountFloatingHud(controller);
    await forceOpenAndResetFloatingHud();
  });

  bindMobileSafeTap(btnSave, async () => {
    await persistFromDrawer();
    probeMsg.className = 'hp-status-banner hp-status-ok';
    probeMsg.textContent = '配置已保存';
  });

  bindMobileSafeTap(btnIndex, async () => {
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

  bindMobileSafeTap(btnProbe, async () => {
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

  bindMobileSafeTap(btnExport, async () => {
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

  bindMobileSafeTap(btnImport, () => {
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
    swAutoBoot.chk.checked = s.autoBootstrapFromWorldInfo !== false;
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
