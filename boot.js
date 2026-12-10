/**
 * @fileoverview HumanPulse v1.0.0 移动端缓存自愈引导入口（SillyTavern `manifest.json` 主入口）。
 *
 * 1. 顶层同步声明 `globalThis.humanPulseIntercept` 与 `globalThis.__HUMAN_PULSE_ACTIVE__`，
 *    确保酒馆生成拦截器与 HumanMind 自动礼让标志零时序丢失；
 * 2. 版本更新时通过 `fetch(..., { cache: 'reload' })` 自动刷新移动端浏览器全部 ES6 模块磁盘缓存；
 * 3. 动态挂载带版本号的 `style.css` 与 `index.js`。
 */

export const HUMANPULSE_BUILD_VERSION = '1.2.0';

const PULSE_ASSETS = Object.freeze([
  './style.css',
  './index.js',
  './core/schema.js',
  './core/affectEngine.js',
  './core/expressionDirector.js',
  './core/autoTuner.js',
  './adapters/storageIdb.js',
  './adapters/apiClient.js',
  './adapters/stBridge.js',
  './ui/floatingHud.js',
  './ui/settingsDrawer.js',
]);

/** @type {Promise<any> | null} */
let mainModulePromise = null;

if (typeof globalThis !== 'undefined') {
  globalThis.__HUMAN_PULSE_ACTIVE__ = true;
}

async function bootHumanPulse() {
  const isBrowserHttp =
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    (import.meta.url.startsWith('http://') || import.meta.url.startsWith('https://'));

  if (isBrowserHttp) {
    try {
      const cssId = 'humanpulse-versioned-css';
      if (!document.getElementById(cssId) && document.head) {
        const cssUrl = new URL('./style.css', import.meta.url);
        cssUrl.searchParams.set('v', HUMANPULSE_BUILD_VERSION);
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
      const flagKey = 'hp_module_cache_ver';
      const cachedVer = typeof localStorage !== 'undefined' ? localStorage.getItem(flagKey) : null;
      if (cachedVer !== HUMANPULSE_BUILD_VERSION && typeof fetch === 'function') {
        await Promise.allSettled(
          PULSE_ASSETS.map((rel) => fetch(new URL(rel, import.meta.url).href, { cache: 'reload' })),
        );
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(flagKey, HUMANPULSE_BUILD_VERSION);
        }
      }
    } catch {
      // ignore
    }

    const entryUrl = new URL('./index.js', import.meta.url);
    entryUrl.searchParams.set('v', HUMANPULSE_BUILD_VERSION);
    return import(entryUrl.href);
  }

  return import(new URL('./index.js', import.meta.url).href);
}

if (typeof globalThis !== 'undefined' && typeof globalThis.humanPulseIntercept !== 'function') {
  globalThis.humanPulseIntercept = async function humanPulseInterceptProxy(
    chat,
    contextSize,
    abort,
    type,
  ) {
    try {
      if (!mainModulePromise) {
        mainModulePromise = bootHumanPulse();
      }
      const mod = await mainModulePromise;
      if (mod && typeof mod.humanPulseIntercept === 'function') {
        return await mod.humanPulseIntercept(chat, contextSize, abort, type);
      }
    } catch (err) {
      console.warn('[HumanPulse] boot proxy bypassed error safely:', err);
    }
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  mainModulePromise = bootHumanPulse().catch((err) => {
    console.warn('[HumanPulse] boot error:', err);
    return null;
  });
}
