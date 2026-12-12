/**
 * @fileoverview PsycheAtlas v1.3.0 极简酒馆扩展栏启动卡（#extensions_settings2 / #extensions_settings）。
 * 参照 st-yuzi-phone/modules/settings-panel.js：全部按钮与开关使用标准原生 click / change 事件，
 * 提供「打开心象图谱」、总开关、悬浮球开关与「重置悬浮图标位置」按钮。
 */

import { normalizeSettings } from '../core/schema.js';
import { getSTExtensionContainer } from '../adapters/stBridge.js';
import { forceOpenAndResetModal, mountFloatingModal, resetFloatingOrbPosition } from './floatingModal.js';

function el(tag, className = '', text = '') {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== '') n.textContent = text;
  return n;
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
  const header = el('button', 'pa-ext-header pa-tap');
  header.type = 'button';
  header.appendChild(el('b', '', '心象图谱 · PsycheAtlas 2.4.1'));
  const chevron = el('span', 'pa-mono', '▾');
  header.appendChild(chevron);

  const body = el('div', 'pa-ext-body');
  let expanded = true;
  const syncExpand = () => {
    header.setAttribute('aria-expanded', String(expanded));
    body.classList.toggle('pa-hidden', !expanded);
    chevron.textContent = expanded ? '▾' : '▸';
  };
  syncExpand();
  header.addEventListener('click', () => {
    expanded = !expanded;
    syncExpand();
  });

  const btnOpenPhone = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full pa-tap', '打开心象图谱')
  );
  btnOpenPhone.type = 'button';
  body.appendChild(btnOpenPhone);

  const makeSwitch = (text) => {
    const lbl = el('label', 'pa-switch pa-tap');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = makeSwitch('启用心象图谱（随每轮消息注入影响输出）');
  const swHud = makeSwitch('显示屏幕悬浮图标（可拖拽，默认开启）');
  body.appendChild(swEnabled.lbl);
  body.appendChild(swHud.lbl);

  const btnResetOrb = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-full pa-tap', '重置悬浮图标位置')
  );
  btnResetOrb.type = 'button';
  body.appendChild(btnResetOrb);

  body.appendChild(
    el('div', 'pa-muted', '人物档案按聊天隔离，可从对话和世界书补全。'),
  );

  drawer.appendChild(header);
  drawer.appendChild(body);
  root.appendChild(drawer);
  container.appendChild(root);

  const persist = async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    next.enabled = Boolean(swEnabled.chk.checked);
    next.showFloatingHud = Boolean(swHud.chk.checked);
    await controller.updateSettings(next);
  };
  swEnabled.chk.addEventListener('change', () => {
    persist().catch(() => {});
  });
  swHud.chk.addEventListener('change', () => {
    persist().catch(() => {});
  });

  btnOpenPhone.addEventListener('click', async () => {
    if (typeof controller.openPhone === 'function') {
      await controller.openPhone();
    } else {
      mountFloatingModal(controller);
      await forceOpenAndResetModal();
    }
  });

  btnResetOrb.addEventListener('click', async () => {
    const next = normalizeSettings(controller.getRuntimeSnapshot().settings);
    if (!next.showFloatingHud) {
      next.showFloatingHud = true;
      await controller.updateSettings(next);
    }
    resetFloatingOrbPosition();
  });

  const sync = (snap) => {
    const s = normalizeSettings(snap.settings);
    swEnabled.chk.checked = s.enabled !== false;
    swHud.chk.checked = s.showFloatingHud !== false;
  };

  controller.subscribe(sync);
  sync(controller.getRuntimeSnapshot());
  return true;
}
