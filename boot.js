/**
 * @fileoverview PsycheAtlas v1.0.0 移动端缓存自愈引导入口（SillyTavern `manifest.json` 主入口）。
 * 1. 顶层同步声明 `globalThis.psycheAtlasIntercept` 与 `globalThis.__PSYCHE_ATLAS_ACTIVE__`；
 * 2. 版本变更时通过 `fetch(..., { cache: 'reload' })` 自动刷新移动端 ES6 子模块与 CSS 磁盘缓存；
 * 3. 动态挂载带版本号参数的 `style.css` 与 `index.js`。
 */

export const PSYCHE_ATLAS_VERSION = '1.0.0';

const ATLAS_ASSETS = Object.freeze([
  './style.css',
  './index.js',
  './core/schema.js',
  './core/temperamentTrait.js',
  './core/adaptationEngine.js',
  './core/narrativeLots.js',
  './core/directorBuilder.js',
  './core/aiExtractor.js',
  './adapters/storageIdb.js',
  './adapters/apiClient.js',
  './adapters/stBridge.js',
  './ui/floatingModal.js',
  './ui/settingsDrawer.js',
]);

/** @type {Promise<any> | null} */
let mainModulePromise = null;

if (typeof globalThis !== 'undefined') {
  globalThis.__PSYCHE_ATLAS_ACTIVE__ = true;
  globalThis.__HUMAN_PULSE_ACTIVE__ = true;
}

async function bootPsycheAtlas() {
  const isBrowserHttp =
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    (import.meta.url.startsWith('http://') || import.meta.url.startsWith('https://'));

  if (isBrowserHttp) {
    try {
      const cssId = 'psycheatlas-versioned-css';
      if (!document.getElementById(cssId) && document.head) {
        const cssUrl = new URL('./style.css', import.meta.url);
        cssUrl.searchParams.set('v', PSYCHE_ATLAS_VERSION);
        const link = document.createElement('link');
        link.id = cssId;
        link.rel = 'stylesheet';
        link.href = cssUrl.href;
        document.head.appendChild(link);
      }
    } catch {
      // ignore
    }

    try {
      const flagKey = 'pa_module_cache_ver';
      const cachedVer = typeof localStorage !== 'undefined' ? localStorage.getItem(flagKey) : null;
      if (cachedVer !== PSYCHE_ATLAS_VERSION && typeof fetch === 'function') {
        await Promise.allSettled(
          ATLAS_ASSETS.map((rel) => fetch(new URL(rel, import.meta.url).href, { cache: 'reload' })),
        );
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(flagKey, PSYCHE_ATLAS_VERSION);
        }
      }
    } catch {
      // ignore
    }

    const entryUrl = new URL('./index.js', import.meta.url);
    entryUrl.searchParams.set('v', PSYCHE_ATLAS_VERSION);
    return import(entryUrl.href);
  }

  return import(new URL('./index.js', import.meta.url).href);
}

if (typeof globalThis !== 'undefined' && typeof globalThis.psycheAtlasIntercept !== 'function') {
  globalThis.psycheAtlasIntercept = async function psycheAtlasInterceptProxy(
    chat,
    contextSize,
    abort,
    type,
  ) {
    try {
      if (!mainModulePromise) mainModulePromise = bootPsycheAtlas();
      const mod = await mainModulePromise;
      if (mod && typeof mod.psycheAtlasIntercept === 'function') {
        return await mod.psycheAtlasIntercept(chat, contextSize, abort, type);
      }
    } catch (err) {
      console.warn('[PsycheAtlas] boot proxy bypassed error safely:', err);
    }
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  mainModulePromise = bootPsycheAtlas().catch((err) => {
    console.warn('[PsycheAtlas] boot error:', err);
    return null;
  });
}
