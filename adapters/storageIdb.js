/**
 * @fileoverview PsycheAtlas IndexedDB 持久化存储适配层（库名 `PsycheAtlasDB`）。
 * 支持按 `characterKey` 严格隔离每个角色的五层心理学 + LOTS 完整档案，
 * 并在无浏览器 IndexedDB 环境下自动回退内存 Map 后端（便于 Node/Vitest 直接验证）。
 */

import {
  ATLAS_SCHEMA_VERSION,
  createDefaultCharacterProfile,
  createDefaultSettings,
  isPlainObject,
  normalizeCharacterKey,
  normalizeCharacterProfile,
  normalizeChatKey,
  normalizeChatLiveliness,
  normalizeSettings,
} from '../core/schema.js';

const DB_NAME = 'PsycheAtlasDB';
const DB_VERSION = 3;
const STORE_CHARACTERS = 'chat_characters';
const STORE_SETTINGS = 'settings';
const STORE_LIVELINESS = 'chat_liveliness';
const SETTINGS_KEY = 'global_settings';

function makeStorageKey(chatKey, characterKey) {
  return `${normalizeChatKey(chatKey)}::${normalizeCharacterKey(characterKey)}`;
}

function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

export function createAtlasStorage() {
  /** @type {Promise<IDBDatabase | null> | null} */
  let dbPromise = null;
  let idbDisabled = false;
  /** @type {Map<string, any>} */
  const memCharacters = new Map();
  /** @type {Map<string, any>} */
  const memLiveliness = new Map();
  /** @type {any} */
  let memSettings = null;

  async function getDb() {
    if (idbDisabled || typeof indexedDB === 'undefined' || !indexedDB) return null;
    if (!dbPromise) {
      dbPromise = new Promise((resolve) => {
        let settled = false;
        const finish = (val, disable = false) => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          if (disable) idbDisabled = true;
          resolve(val);
        };
        const timer = setTimeout(() => finish(null, true), 2000);
        try {
          const req = indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_CHARACTERS)) {
              const store = db.createObjectStore(STORE_CHARACTERS, { keyPath: 'storageKey' });
              store.createIndex('chatKey', 'chatKey', { unique: false });
            }
            if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
              db.createObjectStore(STORE_SETTINGS, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(STORE_LIVELINESS)) {
              db.createObjectStore(STORE_LIVELINESS, { keyPath: 'chatKey' });
            }
          };
          req.onsuccess = () => finish(req.result, false);
          req.onerror = () => finish(null, true);
          req.onblocked = () => finish(null, true);
        } catch {
          finish(null, true);
        }
      });
    }
    return dbPromise;
  }

  function runTx(db, storeName, mode, op) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (ok) resolve(val);
        else reject(val);
      };
      const timer = setTimeout(() => done(false, new Error('IndexedDB tx timeout')), 2500);
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = op(store);
        let result;
        if (req && typeof req === 'object' && 'onsuccess' in req) {
          req.onsuccess = () => {
            result = req.result;
          };
          req.onerror = () => done(false, req.error || new Error('IndexedDB request failed'));
        }
        tx.oncomplete = () => done(true, result);
        tx.onerror = () => done(false, tx.error || new Error('IndexedDB tx failed'));
        tx.onabort = () => done(false, tx.error || new Error('IndexedDB tx aborted'));
      } catch (err) {
        done(false, err);
      }
    });
  }

  async function hasCharacterProfile(characterKey, chatKey = 'default_chat') {
    const ck = normalizeChatKey(chatKey);
    const key = normalizeCharacterKey(characterKey);
    const sk = makeStorageKey(ck, key);
    const db = await getDb();
    if (db !== null) {
      try {
        const rec = await runTx(db, STORE_CHARACTERS, 'readonly', (s) => s.get(sk));
        return Boolean(rec && isPlainObject(rec));
      } catch {
        idbDisabled = true;
      }
    }
    return memCharacters.has(sk);
  }

  async function getCharacterProfile(characterKey, meta = {}) {
    const ck = normalizeChatKey(meta?.chatKey);
    const key = normalizeCharacterKey(characterKey);
    const sk = makeStorageKey(ck, key);
    const db = await getDb();
    let rec = null;
    if (db !== null) {
      try {
        rec = await runTx(db, STORE_CHARACTERS, 'readonly', (s) => s.get(sk));
      } catch {
        idbDisabled = true;
        rec = memCharacters.get(sk) || null;
      }
    } else {
      rec = memCharacters.get(sk) || null;
    }

    if (isPlainObject(rec) && isPlainObject(rec.profile)) {
      return normalizeCharacterProfile(rec.profile, {
        chatKey: ck,
        characterKey: key,
        characterName: meta?.characterName,
        characterId: meta?.characterId,
        now: meta?.now,
      });
    }
    if (meta?.requireExisting) return null;
    return createDefaultCharacterProfile({
      chatKey: ck,
      characterKey: key,
      characterName: meta?.characterName || key,
      characterId: meta?.characterId || key,
      now: meta?.now,
    });
  }

  async function saveCharacterProfile(characterKey, profile, chatKeyOverride = null) {
    const ck = normalizeChatKey(chatKeyOverride || profile?.chatKey);
    const key = normalizeCharacterKey(characterKey);
    const sk = makeStorageKey(ck, key);
    const normalized = normalizeCharacterProfile(profile, { chatKey: ck, characterKey: key });
    const record = {
      storageKey: sk,
      chatKey: ck,
      characterKey: key,
      updatedAt: normalized.meta.updatedAt,
      profile: cloneJson(normalized),
    };
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_CHARACTERS, 'readwrite', (s) => s.put(record));
      } catch {
        idbDisabled = true;
        memCharacters.set(sk, record);
      }
    } else {
      memCharacters.set(sk, record);
    }
    return normalized;
  }

  async function deleteCharacterProfile(characterKey, chatKey = 'default_chat') {
    const ck = normalizeChatKey(chatKey);
    const key = normalizeCharacterKey(characterKey);
    const sk = makeStorageKey(ck, key);
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_CHARACTERS, 'readwrite', (s) => s.delete(sk));
      } catch {
        idbDisabled = true;
        memCharacters.delete(sk);
      }
    } else {
      memCharacters.delete(sk);
    }
  }

  async function listAllCharacters(chatKeyFilter = null) {
    const db = await getDb();
    /** @type {any[]} */
    const wantChat = chatKeyFilter ? normalizeChatKey(chatKeyFilter) : null;
    let rows = [];
    if (db !== null) {
      try {
        rows = (await runTx(db, STORE_CHARACTERS, 'readonly', (s) =>
          wantChat && s.indexNames.contains('chatKey') ? s.index('chatKey').getAll(wantChat) : s.getAll(),
        )) || [];
      } catch {
        idbDisabled = true;
        rows = Array.from(memCharacters.values());
      }
    } else {
      rows = Array.from(memCharacters.values());
    }

    return rows
      .filter((r) => isPlainObject(r) && isPlainObject(r.profile))
      .filter((r) => (!wantChat ? true : normalizeChatKey(r.chatKey || r.profile?.chatKey) === wantChat))
      .map((r) =>
        normalizeCharacterProfile(r.profile, {
          chatKey: r.chatKey || r.profile?.chatKey,
          characterKey: r.characterKey,
        }),
      )
      .sort((a, b) => (b.meta.updatedAt || 0) - (a.meta.updatedAt || 0));
  }

  async function getSettings() {
    const db = await getDb();
    let rec = null;
    if (db !== null) {
      try {
        rec = await runTx(db, STORE_SETTINGS, 'readonly', (s) => s.get(SETTINGS_KEY));
      } catch {
        idbDisabled = true;
        rec = memSettings;
      }
    } else {
      rec = memSettings;
    }
    if (isPlainObject(rec) && isPlainObject(rec.settings)) {
      return normalizeSettings(rec.settings);
    }
    return createDefaultSettings();
  }

  async function saveSettings(settings) {
    const normalized = normalizeSettings(settings);
    const record = { id: SETTINGS_KEY, updatedAt: Date.now(), settings: cloneJson(normalized) };
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_SETTINGS, 'readwrite', (s) => s.put(record));
      } catch {
        idbDisabled = true;
        memSettings = record;
      }
    } else {
      memSettings = record;
    }
    return normalized;
  }

  async function getChatLiveliness(chatKey = 'default_chat') {
    const ck = normalizeChatKey(chatKey);
    const db = await getDb();
    let rec = null;
    if (db !== null) {
      try {
        rec = await runTx(db, STORE_LIVELINESS, 'readonly', (s) => s.get(ck));
      } catch {
        idbDisabled = true;
        rec = memLiveliness.get(ck) || null;
      }
    } else {
      rec = memLiveliness.get(ck) || null;
    }
    if (isPlainObject(rec) && isPlainObject(rec.data)) {
      return normalizeChatLiveliness(rec.data, ck);
    }
    return normalizeChatLiveliness({}, ck);
  }

  async function saveChatLiveliness(chatKey, data) {
    const ck = normalizeChatKey(chatKey || data?.chatKey);
    const normalized = normalizeChatLiveliness(data, ck);
    const record = { chatKey: ck, updatedAt: Date.now(), data: cloneJson(normalized) };
    const db = await getDb();
    if (db !== null) {
      try {
        await runTx(db, STORE_LIVELINESS, 'readwrite', (s) => s.put(record));
      } catch {
        idbDisabled = true;
        memLiveliness.set(ck, record);
      }
    } else {
      memLiveliness.set(ck, record);
    }
    return normalized;
  }

  async function exportAllBackup() {
    const [characters, settings, db] = await Promise.all([listAllCharacters(), getSettings(), getDb()]);
    const rows = db
      ? await runTx(db, STORE_LIVELINESS, 'readonly', (store) => store.getAll())
      : Array.from(memLiveliness.values());
    const chats = rows.map(({ data, chatKey }) => normalizeChatLiveliness(data, chatKey));
    // Provider URLs can also embed private credentials. Keep connection settings device-local.
    delete settings.api;
    return JSON.stringify(
      {
        app: 'PsycheAtlas',
        schemaVersion: ATLAS_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        settings,
        characters,
        chats,
      },
      null,
      2,
    );
  }

  async function importAllBackup(jsonString) {
    if (typeof jsonString !== 'string' || !jsonString.trim()) {
      return { ok: false, count: 0, error: '导入内容为空' };
    }
    let parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch {
      return { ok: false, count: 0, error: 'JSON 格式解析失败，请确认备份文件完整' };
    }
    if (!isPlainObject(parsed) || (parsed.app && parsed.app !== 'PsycheAtlas') || !Array.isArray(parsed.characters)) {
      return { ok: false, count: 0, error: '文件格式不匹配，缺少 characters 角色列表' };
    }
    let count = 0;
    for (const item of parsed.characters) {
      if (!isPlainObject(item)) continue;
      const norm = normalizeCharacterProfile(item);
      await saveCharacterProfile(norm.characterKey, norm, norm.chatKey);
      count += 1;
    }
    for (const chat of Array.isArray(parsed.chats) ? parsed.chats : []) {
      if (isPlainObject(chat) && typeof chat.chatKey === 'string' && chat.chatKey.trim()) {
        await saveChatLiveliness(chat.chatKey, chat);
      }
    }
    if (isPlainObject(parsed.settings)) {
      const local = await getSettings();
      const incoming = Array.isArray(parsed.settings.blockedNames) ? parsed.settings.blockedNames : [];
      await saveSettings({ ...parsed.settings, api: local.api, blockedNames: [...local.blockedNames, ...incoming] });
    }
    return { ok: true, count, error: null };
  }

  function clearMemoryBackend() {
    memCharacters.clear();
    memLiveliness.clear();
    memSettings = null;
  }

  return {
    hasCharacterProfile,
    getCharacterProfile,
    saveCharacterProfile,
    deleteCharacterProfile,
    listAllCharacters,
    getChatLiveliness,
    saveChatLiveliness,
    getSettings,
    saveSettings,
    exportAllBackup,
    importAllBackup,
    clearMemoryBackend,
  };
}

const defaultStorage = createAtlasStorage();
export const hasCharacterProfile = defaultStorage.hasCharacterProfile;
export const getCharacterProfile = defaultStorage.getCharacterProfile;
export const saveCharacterProfile = defaultStorage.saveCharacterProfile;
export const deleteCharacterProfile = defaultStorage.deleteCharacterProfile;
export const listAllCharacters = defaultStorage.listAllCharacters;
export const getChatLiveliness = defaultStorage.getChatLiveliness;
export const saveChatLiveliness = defaultStorage.saveChatLiveliness;
export const getSettings = defaultStorage.getSettings;
export const saveSettings = defaultStorage.saveSettings;
export const exportAllBackup = defaultStorage.exportAllBackup;
export const importAllBackup = defaultStorage.importAllBackup;
export const clearMemoryBackend = defaultStorage.clearMemoryBackend;
