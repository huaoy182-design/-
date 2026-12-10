/**
 * @fileoverview HumanPulse IndexedDB 本地角色情绪档案库（自动支持 Node 内存回退）。
 *
 * 数据库：`HumanPulseDB`
 * Object Stores：
 * - `characters`：按 `characterKey` 独立存储每个角色的 12 维情绪状态、7 维性格基底与脉搏历史日志；
 * - `settings`：存储全局配置与主力 API 参数。
 */

import {
  createDefaultCharacterState,
  createDefaultSettings,
  isPlainObject,
  normalizeCharacterKey,
  normalizeCharacterState,
  normalizeSettings,
} from '../core/schema.js';

export const DB_NAME = 'HumanPulseDB';
export const DB_VERSION = 1;
export const STORE_CHARACTERS = 'characters';
export const STORE_SETTINGS = 'settings';
export const BACKUP_FORMAT = 'HumanPulseBackup';
export const BACKUP_VERSION = 1;

const GLOBAL_SETTINGS_KEY = 'global';

function cloneJson(val) {
  return JSON.parse(JSON.stringify(val));
}

export function createPulseStorage(options = {}) {
  const customIdb = options?.indexedDB;
  /** @type {Map<string, any>} */
  const memCharacters = new Map();
  /** @type {Map<string, any>} */
  const memSettings = new Map();

  /** @type {Promise<IDBDatabase | null> | null} */
  let dbPromise = null;
  let idbDisabled = false;

  function resolveIdb() {
    if (idbDisabled) return null;
    if (customIdb !== undefined) return customIdb;
    if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
      return globalThis.indexedDB;
    }
    return null;
  }

  function getDb() {
    const idb = resolveIdb();
    if (!idb || typeof idb.open !== 'function') {
      return Promise.resolve(null);
    }
    if (dbPromise !== null) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_CHARACTERS)) {
            db.createObjectStore(STORE_CHARACTERS, { keyPath: 'characterKey' });
          }
          if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
            db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            db.close();
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          idbDisabled = true;
          dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          idbDisabled = true;
          dbPromise = null;
          resolve(null);
        };
      } catch {
        idbDisabled = true;
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  }

  function runTx(db, storeName, mode, op) {
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = op(store);
        let result;
        req.onsuccess = () => {
          result = req.result;
        };
        req.onerror = () => reject(req.error || new Error('IDB request error'));
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('IDB tx error'));
        tx.onabort = () => reject(tx.error || new Error('IDB tx aborted'));
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * 检查某个角色是否已有持久化档案。
   * @param {string} characterKey
   * @returns {Promise<boolean>}
   */
  async function hasCharacterState(characterKey) {
    const key = normalizeCharacterKey(characterKey);
    const db = await getDb();
    if (db !== null) {
      try {
        const rec = await runTx(db, STORE_CHARACTERS, 'readonly', (s) => s.get(key));
        return Boolean(rec && isPlainObject(rec));
      } catch {
        idbDisabled = true;
      }
    }
    return memCharacters.has(key);
  }

  /**
   * 获取指定角色的独立情绪档案（不存在时返回归一化默认档案）。
   * @param {string} characterKey
   * @param {{ characterName?: string, characterId?: string, now?: number }} [meta={}]
   */
  async function getCharacterState(characterKey, meta = {}) {
    const key = normalizeCharacterKey(characterKey);
    const db = await getDb();
    let rec = null;

    if (db !== null) {
      try {
        rec = await runTx(db, STORE_CHARACTERS, 'readonly', (s) => s.get(key));
      } catch {
        idbDisabled = true;
        rec = memCharacters.get(key) || null;
      }
    } else {
      rec = memCharacters.get(key) || null;
    }

    if (isPlainObject(rec) && isPlainObject(rec.state)) {
      return normalizeCharacterState(rec.state, {
        characterKey: key,
        characterName: meta?.characterName,
        characterId: meta?.characterId,
        now: meta?.now,
      });
    }
    return createDefaultCharacterState({
      characterKey: key,
      characterName: meta?.characterName || key,
      characterId: meta?.characterId || key,
      now: meta?.now,
    });
  }

  /**
   * 保存指定角色的独立情绪档案。
   * @param {string} characterKey
   * @param {unknown} state
   */
  async function saveCharacterState(characterKey, state) {
    const key = normalizeCharacterKey(characterKey);
    const normalized = normalizeCharacterState(state, { characterKey: key });
    const record = {
      characterKey: key,
      updatedAt: normalized.meta.updatedAt,
      state: cloneJson(normalized),
    };

    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_CHARACTERS, 'readwrite', (s) => s.put(record));
      } catch {
        idbDisabled = true;
        memCharacters.set(key, record);
      }
    } else {
      memCharacters.set(key, record);
    }
    return normalized;
  }

  /**
   * 删除或重置指定角色的情绪档案。
   * @param {string} characterKey
   * @param {{ characterName?: string, characterId?: string }} [meta={}]
   */
  async function resetCharacterState(characterKey, meta = {}) {
    const key = normalizeCharacterKey(characterKey);
    const fresh = createDefaultCharacterState({
      characterKey: key,
      characterName: meta?.characterName || key,
      characterId: meta?.characterId || key,
    });
    return saveCharacterState(key, fresh);
  }

  /**
   * 删除指定角色档案。
   * @param {string} characterKey
   */
  async function deleteCharacterState(characterKey) {
    const key = normalizeCharacterKey(characterKey);
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_CHARACTERS, 'readwrite', (s) => s.delete(key));
      } catch {
        idbDisabled = true;
        memCharacters.delete(key);
      }
    } else {
      memCharacters.delete(key);
    }
  }

  /**
   * 列出全部已建档角色的完整状态列表（按最近更新时间降序排列）。
   */
  async function listAllCharacters() {
    const db = await getDb();
    /** @type {any[]} */
    let records = [];
    if (db !== null) {
      try {
        const all = await runTx(db, STORE_CHARACTERS, 'readonly', (s) => s.getAll());
        records = Array.isArray(all) ? all : [];
      } catch {
        idbDisabled = true;
        records = Array.from(memCharacters.values());
      }
    } else {
      records = Array.from(memCharacters.values());
    }

    const states = [];
    for (const item of records) {
      if (!isPlainObject(item) || typeof item.characterKey !== 'string') continue;
      states.push(normalizeCharacterState(item.state, { characterKey: item.characterKey }));
    }
    states.sort((a, b) => b.meta.updatedAt - a.meta.updatedAt);
    return states;
  }

  /**
   * 读取全局设置。
   */
  async function getSettings() {
    const db = await getDb();
    let rec = null;
    if (db !== null) {
      try {
        rec = await runTx(db, STORE_SETTINGS, 'readonly', (s) => s.get(GLOBAL_SETTINGS_KEY));
      } catch {
        idbDisabled = true;
        rec = memSettings.get(GLOBAL_SETTINGS_KEY) || null;
      }
    } else {
      rec = memSettings.get(GLOBAL_SETTINGS_KEY) || null;
    }
    if (isPlainObject(rec) && isPlainObject(rec.settings)) {
      return normalizeSettings(rec.settings);
    }
    return createDefaultSettings();
  }

  /**
   * 保存全局设置。
   * @param {unknown} settings
   */
  async function saveSettings(settings) {
    const normalized = normalizeSettings(settings);
    const rec = {
      key: GLOBAL_SETTINGS_KEY,
      updatedAt: Date.now(),
      settings: cloneJson(normalized),
    };
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_SETTINGS, 'readwrite', (s) => s.put(rec));
      } catch {
        idbDisabled = true;
        memSettings.set(GLOBAL_SETTINGS_KEY, rec);
      }
    } else {
      memSettings.set(GLOBAL_SETTINGS_KEY, rec);
    }
    return normalized;
  }

  /**
   * 导出整库备份 JSON（全部角色情绪档案 + 全局设置）。
   */
  async function exportAllBackup() {
    const characters = await listAllCharacters();
    const settings = await getSettings();
    return JSON.stringify(
      {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: Date.now(),
        settings,
        characters,
      },
      null,
      2,
    );
  }

  /**
   * 导入整库备份 JSON。
   * @param {string} jsonString
   */
  async function importAllBackup(jsonString) {
    if (typeof jsonString !== 'string' || !jsonString.trim()) {
      return { ok: false, error: '备份文件内容为空' };
    }
    let parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch (err) {
      return { ok: false, error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}` };
    }
    if (!isPlainObject(parsed) || parsed.format !== BACKUP_FORMAT) {
      return { ok: false, error: '非法的 HumanPulse 备份格式' };
    }
    if (!Array.isArray(parsed.characters)) {
      return { ok: false, error: '备份缺少 characters 数组' };
    }

    if (isPlainObject(parsed.settings)) {
      await saveSettings(parsed.settings);
    }
    let count = 0;
    for (const charState of parsed.characters) {
      if (!isPlainObject(charState)) continue;
      const key = normalizeCharacterKey(charState.characterKey || charState.characterId || charState.characterName);
      await saveCharacterState(key, charState);
      count += 1;
    }
    return { ok: true, count };
  }

  function clearMemoryBackend() {
    memCharacters.clear();
    memSettings.clear();
  }

  return {
    hasCharacterState,
    getCharacterState,
    saveCharacterState,
    resetCharacterState,
    deleteCharacterState,
    listAllCharacters,
    getSettings,
    saveSettings,
    exportAllBackup,
    importAllBackup,
    clearMemoryBackend,
  };
}

const defaultStorage = createPulseStorage();

export const hasCharacterState = defaultStorage.hasCharacterState;
export const getCharacterState = defaultStorage.getCharacterState;
export const saveCharacterState = defaultStorage.saveCharacterState;
export const resetCharacterState = defaultStorage.resetCharacterState;
export const deleteCharacterState = defaultStorage.deleteCharacterState;
export const listAllCharacters = defaultStorage.listAllCharacters;
export const getSettings = defaultStorage.getSettings;
export const saveSettings = defaultStorage.saveSettings;
export const exportAllBackup = defaultStorage.exportAllBackup;
export const importAllBackup = defaultStorage.importAllBackup;
export const clearMemoryBackend = defaultStorage.clearMemoryBackend;
