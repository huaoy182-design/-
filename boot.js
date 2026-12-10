/**
 * @fileoverview PsycheAtlas v1.1.1 零阻塞引导入口（SillyTavern `manifest.json` 主入口）。
 * 1. 顶层同步声明 `globalThis.psycheAtlasIntercept` 与共存标志；
 * 2. 立即导入 `./index.js`（绝不因网络预热阻塞启动，也绝不给内部子模块拼不同 query 参数导致双实例分裂）；
 * 3. 若首次导入失败自动清空 Promise 允许重试恢复。
 */

export const PSYCHE_ATLAS_VERSION = '1.1.1';

/** @type {Promise<any> | null} */
let mainModulePromise = null;

if (typeof globalThis !== 'undefined') {
  globalThis.__PSYCHE_ATLAS_ACTIVE__ = true;
  globalThis.__HUMAN_PULSE_ACTIVE__ = true;
}

function ensureVersionedStylesheet() {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.head) return;
  if (!import.meta.url.startsWith('http://') && !import.meta.url.startsWith('https://')) return;
  try {
    const cssId = 'psycheatlas-versioned-css';
    const cssUrl = new URL('./style.css', import.meta.url);
    cssUrl.searchParams.set('v', PSYCHE_ATLAS_VERSION);
    let link = /** @type {HTMLLinkElement | null} */ (document.getElementById(cssId));
    if (!link) {
      link = document.createElement('link');
      link.id = cssId;
      link.rel = 'stylesheet';
      document.head.appendChild(link);
    }
    if (link.href !== cssUrl.href) {
      link.href = cssUrl.href;
    }
  } catch {
    // ignore
  }
}

async function bootPsycheAtlas() {
  ensureVersionedStylesheet();
  const entryUrl = new URL('./index.js', import.meta.url);
  return import(entryUrl.href);
}

function loadMainModule() {
  if (!mainModulePromise) {
    mainModulePromise = bootPsycheAtlas().catch((err) => {
      console.warn('[PsycheAtlas] boot import error (will retry):', err);
      mainModulePromise = null;
      return null;
    });
  }
  return mainModulePromise;
}

if (typeof globalThis !== 'undefined' && typeof globalThis.psycheAtlasIntercept !== 'function') {
  globalThis.psycheAtlasIntercept = async function psycheAtlasInterceptProxy(
    chat,
    contextSize,
    abort,
    type,
  ) {
    try {
      const mod = await loadMainModule();
      if (mod && typeof mod.psycheAtlasIntercept === 'function') {
        return await mod.psycheAtlasIntercept(chat, contextSize, abort, type);
      }
    } catch (err) {
      console.warn('[PsycheAtlas] boot proxy bypassed error safely:', err);
    }
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  loadMainModule();
}
