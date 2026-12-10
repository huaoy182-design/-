/**
 * @fileoverview PsycheAtlas v1.1.0 极简酒馆扩展栏启动卡（#extensions_settings2）。
 * 保持酒馆扩展栏清爽整洁：提供「📱 打开心象小手机」主按钮与总开关/悬浮窗开关（默认关），
 * API 配置统一收拢到小手机内部的「⚙️ 设置」页面。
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
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      invoke(e);
    },
    { passive: false },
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
  header.appendChild(el('b', '', '📱 PsycheAtlas 心象小手机 · v1.1.1'));
  const chevron = el('span', 'pa-mono', '▾');
  header.appendChild(chevron);

  const body = el('div', 'pa-ext-body');
  let expanded = true;
  const syncExpand = () => {
    body.classList.toggle('pa-hidden', !expanded);
    chevron.textContent = expanded ? '▾' : '▸';
  };
  syncExpand();
  bindMobileSafeTap(header, () => {
    expanded = !expanded;
    syncExpand();
  });

  const btnOpenPhone = /** @type {HTMLButtonElement} */ (
    el('button', 'pa-btn pa-btn-primary pa-btn-full', '📱 打开心象小手机')
  );
  btnOpenPhone.type = 'button';
  body.appendChild(btnOpenPhone);

  const makeSwitch = (text) => {
    const lbl = el('label', 'pa-switch');
    const chk = /** @type {HTMLInputElement} */ (el('input'));
    chk.type = 'checkbox';
    lbl.appendChild(chk);
    lbl.appendChild(el('span', '', text));
    return { lbl, chk };
  };
  const swEnabled = makeSwitch('启用心象图谱（随每轮消息注入影响输出）');
  const swHud = makeSwitch('显示屏幕悬浮按钮（默认关闭）');
  body.appendChild(swEnabled.lbl);
  body.appendChild(swHud.lbl);
  body.appendChild(
    el('div', 'pa-muted', '提示：人物性格维度、API 配置与备份均在小手机界面内，也可从输入框左侧魔法棒菜单打开。'),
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
  swEnabled.chk.addEventListener('change', () => persist());
  swHud.chk.addEventListener('change', () => persist());

  bindMobileSafeTap(btnOpenPhone, async () => {
    if (typeof controller.openPhone === 'function') {
      await controller.openPhone();
    } else {
      mountFloatingModal(controller);
      await forceOpenAndResetModal();
    }
  });

  const sync = (snap) => {
    const s = normalizeSettings(snap.settings);
    swEnabled.chk.checked = s.enabled !== false;
    swHud.chk.checked = s.showFloatingHud === true;
  };

  controller.subscribe(sync);
  sync(controller.getRuntimeSnapshot());
  return true;
}
