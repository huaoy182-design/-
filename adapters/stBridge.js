/**
 * @fileoverview SillyTavern 宿主桥接适配层（零相对路径 script.js 耦合，全量安全判空）。
 * 支持彻底脱离角色卡束缚：自动聚合读取酒馆全局世界书（globalSelect）、聊天绑定世界书、
 * 角色绑定世界书与内嵌 character_book，按人物名与别名精准比对匹配条目。
 */

import { isPlainObject, normalizeCharacterKey, normalizeChatKey } from '../core/schema.js';

const EXTENSION_PROMPT_KEY = 'psycheatlas_director';

export function getSTContext() {
  try {
    const st = globalThis?.SillyTavern;
    if (st && typeof st.getContext === 'function') {
      const ctx = st.getContext();
      if (ctx && typeof ctx === 'object') return ctx;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * 参照 st-yuzi-phone chat-identity.js 稳定解析当前聊天会话标识（自动识别当前在哪个聊天里，不读取角色卡到 UI）。
 * @returns {{ chatKey: string, rawChatId: string, hasActiveChat: boolean }}
 */
export function getCurrentChatIdentity() {
  const ctx = getSTContext();
  let rawChatId = '';
  try {
    const fnRes = typeof ctx?.getCurrentChatId === 'function' ? ctx.getCurrentChatId() : '';
    if (typeof fnRes === 'string' && fnRes.trim()) rawChatId = fnRes.trim();
  } catch {
    // ignore
  }
  if (!rawChatId && ctx) {
    for (const k of ['chatId', 'chat_id', 'chat_file']) {
      if (typeof ctx[k] === 'string' && ctx[k].trim()) {
        rawChatId = ctx[k].trim();
        break;
      }
    }
  }
  if (!rawChatId && typeof globalThis !== 'undefined' && globalThis.TavernHelper) {
    for (const k of ['chatId', 'chat_id', 'currentChatId']) {
      const v = globalThis.TavernHelper[k];
      if (typeof v === 'string' && v.trim()) {
        rawChatId = v.trim();
        break;
      }
    }
  }

  const groupId = typeof ctx?.groupId === 'string' && ctx.groupId.trim()
    ? ctx.groupId.trim()
    : typeof ctx?.group_id === 'string' && ctx.group_id.trim()
      ? ctx.group_id.trim()
      : '';
  const charList = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const charIdx = ctx?.characterId;
  const charObj = charIdx !== undefined && charIdx !== null && charList[charIdx] ? charList[charIdx] : null;
  const hostScope = groupId
    ? `grp:${groupId}`
    : typeof charObj?.avatar === 'string' && charObj.avatar.trim()
      ? `chr:${charObj.avatar.trim()}`
      : charIdx !== undefined && charIdx !== null && String(charIdx).trim()
        ? `chr:${String(charIdx).trim()}`
        : '';

  if (!rawChatId) {
    return {
      chatKey: 'default_chat',
      rawChatId: '',
      hasActiveChat: false,
    };
  }

  const composite = hostScope && !rawChatId.includes('::') ? `${hostScope}::${rawChatId}` : rawChatId;
  return {
    chatKey: normalizeChatKey(composite),
    rawChatId,
    hasActiveChat: true,
  };
}

export function getCurrentChatKey() {
  return getCurrentChatIdentity().chatKey;
}

export function getActiveCharacterIdentity() {
  const ctx = getSTContext();
  if (!ctx) return null;

  const charIdx = ctx.characterId;
  const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
  const charObj =
    charIdx !== undefined && charIdx !== null && charList[charIdx] ? charList[charIdx] : null;

  const rawName =
    (typeof charObj?.name === 'string' && charObj.name.trim()) ||
    (typeof ctx.name2 === 'string' && ctx.name2.trim()) ||
    '';
  const rawAvatar = typeof charObj?.avatar === 'string' && charObj.avatar.trim() ? charObj.avatar.trim() : '';
  const rawId = rawAvatar || (charIdx !== undefined && charIdx !== null ? String(charIdx) : '') || rawName;
  if (!rawName && !rawId) return null;

  return {
    characterKey: normalizeCharacterKey(rawAvatar || rawName || rawId),
    characterId: rawId,
    characterName: rawName || rawId,
    avatar: rawAvatar,
    chatId: typeof ctx.chatId === 'string' ? ctx.chatId : '',
  };
}

export function listAvailableSTCharacters() {
  const ctx = getSTContext();
  const list = Array.isArray(ctx?.characters) ? ctx.characters : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const c = list[i];
    if (!c || typeof c !== 'object') continue;
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    const avatar = typeof c.avatar === 'string' ? c.avatar.trim() : '';
    if (!name && !avatar) continue;
    const key = normalizeCharacterKey(avatar || name || String(i));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ characterKey: key, characterId: avatar || String(i), characterName: name || avatar });
  }
  return out;
}

export function getRecentMessages(limit = 8) {
  const ctx = getSTContext();
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const out = [];
  for (let i = chat.length - 1; i >= 0 && out.length < limit; i -= 1) {
    const msg = chat[i];
    if (!msg || typeof msg !== 'object' || msg.is_system === true) continue;
    const text =
      typeof msg.mes === 'string'
        ? msg.mes.trim()
        : typeof msg.content === 'string'
          ? msg.content.trim()
          : '';
    if (!text) continue;
    out.push({
      role: msg.is_user === true ? 'user' : 'assistant',
      name: typeof msg.name === 'string' ? msg.name.trim() : '',
      content: text,
      timestamp: typeof msg.send_date === 'number' ? msg.send_date : Date.now(),
    });
  }
  return out.reverse();
}

function normalizeRawWorldEntry(raw, bookName, mapKey = '') {
  if (!isPlainObject(raw)) return null;
  if (raw.disable === true || raw.enabled === false) return null;
  const content = typeof raw.content === 'string' ? raw.content.trim() : '';
  if (!content) return null;

  const primaryRaw = Array.isArray(raw.key) ? raw.key : Array.isArray(raw.keys) ? raw.keys : [];
  const secondaryRaw = Array.isArray(raw.keysecondary)
    ? raw.keysecondary
    : Array.isArray(raw.secondary_keys)
      ? raw.secondary_keys
      : [];

  const keys = primaryRaw
    .map((k) => (typeof k === 'string' ? k.trim() : ''))
    .filter(Boolean);
  const keysecondary = secondaryRaw
    .map((k) => (typeof k === 'string' ? k.trim() : ''))
    .filter(Boolean);

  const comment =
    (typeof raw.comment === 'string' && raw.comment.trim()) ||
    (typeof raw.name === 'string' && raw.name.trim()) ||
    keys[0] ||
    '';

  return {
    bookName: String(bookName || '世界书'),
    uid: String(raw.uid ?? raw.id ?? (mapKey || comment)),
    comment,
    keys,
    keysecondary,
    content,
    constant: raw.constant === true,
  };
}

function collectActiveWorldBookDescriptors(ctx) {
  /** @type {Map<string, Set<string>>} */
  const bookSources = new Map();
  const addBook = (v, src) => {
    if (typeof v !== 'string') return;
    const name = v.trim();
    if (!name) return;
    if (!bookSources.has(name)) bookSources.set(name, new Set());
    bookSources.get(name).add(src);
  };
  const addList = (arr, src) => {
    if (Array.isArray(arr)) arr.forEach((v) => addBook(v, src));
  };

  let hasAuthoritativeGlobal = false;
  if (typeof globalThis !== 'undefined' && Array.isArray(globalThis.selected_world_info)) {
    hasAuthoritativeGlobal = true;
    addList(globalThis.selected_world_info, 'global');
  }
  if (ctx) {
    if (Array.isArray(ctx.world_info?.globalSelect)) {
      hasAuthoritativeGlobal = true;
      addList(ctx.world_info.globalSelect, 'globalSelect');
    } else if (Array.isArray(ctx.extensionSettings?.world_info?.globalSelect)) {
      hasAuthoritativeGlobal = true;
      addList(ctx.extensionSettings.world_info.globalSelect, 'extensionSettings');
    }
    if (Array.isArray(ctx.selected_world_info)) {
      hasAuthoritativeGlobal = true;
      addList(ctx.selected_world_info, 'ctxGlobal');
    }
    // 当前聊天绑定的世界书
    addBook(ctx.chatMetadata?.world_info, 'chatMetadata');
    addBook(ctx.chat_metadata?.world_info, 'chat_metadata');
    // 宿主提供的外部关联世界书（不读取角色卡正文）
    const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
    const curChar =
      ctx.characterId !== undefined && ctx.characterId !== null ? charList[ctx.characterId] : null;
    addBook(curChar?.data?.extensions?.world, 'boundWorld');
    const extraWorlds = ctx.extensionSettings?.world_info?.charLore;
    if (Array.isArray(extraWorlds) && curChar?.avatar) {
      const avatarBase = curChar.avatar.replace(/\.[^.]+$/, '');
      for (const item of extraWorlds) {
        if (
          item &&
          (item.name === curChar.avatar || item.name === avatarBase) &&
          Array.isArray(item.extraBooks)
        ) {
          addList(item.extraBooks, 'extraBooks');
        }
      }
    }
  }

  // DOM 兜底：仅当权威全局列表不可用时，读取 #world_info 选中项文本标签
  if (!hasAuthoritativeGlobal && typeof document !== 'undefined') {
    try {
      const sel = document.getElementById('world_info');
      if (sel && 'selectedOptions' in sel) {
        for (const opt of Array.from(/** @type {HTMLSelectElement} */ (sel).selectedOptions || [])) {
          addBook(opt.textContent, 'dom');
        }
      }
    } catch {
      // ignore
    }
  }

  return Array.from(bookSources.entries()).map(([name, sources]) => ({
    name,
    sources: Array.from(sources),
  }));
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} 超时 (${ms}ms)`)), ms);
    Promise.resolve(promise).then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function unpackWorldEntries(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data.map((raw, idx) => ({ raw, mapKey: String(idx) }));
  if (Array.isArray(data.entries)) return data.entries.map((raw, idx) => ({ raw, mapKey: String(idx) }));
  if (isPlainObject(data.entries)) {
    return Object.entries(data.entries).map(([k, raw]) => ({ raw, mapKey: k }));
  }
  return [];
}

async function fetchWorldBookWithDiagnostics(ctx, bookName) {
  const attempted = [];

  // 途径 1：官方 SillyTavern.getContext().loadWorldInfo(name)
  if (ctx && typeof ctx.loadWorldInfo === 'function') {
    attempted.push('ctx.loadWorldInfo');
    try {
      const data = await withTimeout(ctx.loadWorldInfo(bookName), 5000, 'loadWorldInfo');
      if (data && (isPlainObject(data.entries) || Array.isArray(data.entries))) {
        return { ok: true, loader: 'ctx.loadWorldInfo', attempted, items: unpackWorldEntries(data), error: null };
      }
    } catch (err) {
      // fallback
      void err;
    }
  }

  // 途径 2：TavernHelper / JS-Slash-Runner（若用户安装了酒馆助手）
  if (typeof globalThis !== 'undefined' && typeof globalThis.TavernHelper?.getLorebookEntries === 'function') {
    attempted.push('TavernHelper.getLorebookEntries');
    try {
      const arr = await withTimeout(globalThis.TavernHelper.getLorebookEntries(bookName), 5000, 'TavernHelper');
      if (Array.isArray(arr)) {
        return { ok: true, loader: 'TavernHelper', attempted, items: unpackWorldEntries(arr), error: null };
      }
    } catch {
      // fallback
    }
  }

  // 途径 3：官方后端接口 POST /api/worldinfo/get（仅浏览器 HTTP 环境）
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    attempted.push('/api/worldinfo/get');
    try {
      const headers =
        ctx && typeof ctx.getRequestHeaders === 'function'
          ? ctx.getRequestHeaders()
          : { 'Content-Type': 'application/json' };
      const resp = await withTimeout(
        fetch('/api/worldinfo/get', {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: bookName }),
        }),
        5000,
        '/api/worldinfo/get',
      );
      if (resp.ok) {
        const data = await resp.json();
        return { ok: true, loader: '/api/worldinfo/get', attempted, items: unpackWorldEntries(data), error: null };
      }
      return { ok: false, loader: null, attempted, items: [], error: `HTTP ${resp.status}` };
    } catch (err) {
      return {
        ok: false,
        loader: null,
        attempted,
        items: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: false, loader: null, attempted, items: [], error: '无可用世界书读取通道' };
}

/**
 * 聚合读取酒馆中当前全部可用世界书条目（全局世界书 + 聊天绑定世界书 + 外部关联世界书），
 * 完全不依赖角色卡正文，并返回可观测的索引诊断信息。
 */
export async function inspectWorldInfo(options = {}) {
  const ctx = getSTContext();
  const chatIdentity = getCurrentChatIdentity();
  /** @type {Array<{ bookName: string, uid: string, comment: string, keys: string[], keysecondary: string[], content: string, constant: boolean }>} */
  const allEntries = [];
  const seenKey = new Set();
  const booksReport = [];

  const pushNormalized = (raw, bookName, mapKey) => {
    const norm = normalizeRawWorldEntry(raw, bookName, mapKey);
    if (!norm) return false;
    const sig = `${norm.bookName}::${norm.uid}`;
    if (seenKey.has(sig)) return false;
    seenKey.add(sig);
    allEntries.push(norm);
    return true;
  };

  const descriptors = collectActiveWorldBookDescriptors(ctx);
  if (descriptors.length > 0) {
    const results = await Promise.all(
      descriptors.map((desc) => fetchWorldBookWithDiagnostics(ctx, desc.name)),
    );
    for (let i = 0; i < descriptors.length; i += 1) {
      const desc = descriptors[i];
      const res = results[i];
      let accepted = 0;
      for (const item of res.items) {
        if (pushNormalized(item.raw, desc.name, item.mapKey)) accepted += 1;
      }
      booksReport.push({
        name: desc.name,
        sources: desc.sources,
        ok: res.ok,
        loader: res.loader,
        rawCount: res.items.length,
        acceptedCount: accepted,
        error: res.error,
      });
    }
  }

  // 兼容：若当前角色卡带内嵌 character_book（仅世界书词条，不读角色卡 description/personality）
  if (ctx) {
    const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
    const curChar =
      ctx.characterId !== undefined && ctx.characterId !== null ? charList[ctx.characterId] : null;
    const charBook = curChar?.data?.character_book || curChar?.character_book;
    const embeddedItems = unpackWorldEntries(charBook);
    if (embeddedItems.length > 0) {
      const bookName = charBook?.name || '内嵌世界书';
      let accepted = 0;
      for (const item of embeddedItems) {
        if (pushNormalized(item.raw, bookName, item.mapKey)) accepted += 1;
      }
      booksReport.push({
        name: bookName,
        sources: ['embedded_book'],
        ok: true,
        loader: 'character_book',
        rawCount: embeddedItems.length,
        acceptedCount: accepted,
        error: null,
      });
    }
  }

  const charName = typeof options?.characterName === 'string' ? options.characterName.trim() : '';
  const matchInfo = charName
    ? findWorldInfoForCharacter(charName, allEntries, Array.isArray(options?.aliases) ? options.aliases : [])
    : null;

  const status =
    booksReport.length === 0
      ? '未检测到已启用的世界书（请在酒馆世界书面板勾选至少一本世界书）'
      : allEntries.length === 0
        ? `检测到 ${booksReport.length} 本世界书，但未读取到启用词条`
        : `已索引 ${booksReport.length} 本世界书，共 ${allEntries.length} 条启用词条`;

  return {
    chatKey: chatIdentity.chatKey,
    status,
    books: booksReport,
    totalEntries: allEntries.length,
    entries: allEntries,
    matches: matchInfo ? matchInfo.matchedEntries.map((e) => ({ bookName: e.bookName, uid: e.uid, comment: e.comment })) : [],
  };
}

export async function loadAllActiveWorldInfoEntries() {
  const report = await inspectWorldInfo();
  return report.entries;
}

/**
 * 按新出现的人物名与别名，在全部世界书条目中精准比对并筛选出属于该人物的设定文本。
 * @param {string} characterName
 * @param {Array<any>} allEntries
 * @param {string[]} [aliases=[]]
 */
export function findWorldInfoForCharacter(characterName, allEntries, aliases = []) {
  const names = Array.from(
    new Set(
      [characterName, ...(Array.isArray(aliases) ? aliases : [])]
        .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
        .filter((s) => s.length >= 1),
    ),
  );
  if (names.length === 0 || !Array.isArray(allEntries) || allEntries.length === 0) {
    return { matchedEntries: [], combinedLoreText: '', matchedBooks: [] };
  }

  const scored = [];
  for (const entry of allEntries) {
    const commentLow = (entry.comment || '').toLowerCase();
    const keysLow = (entry.keys || []).map((k) => k.toLowerCase());
    const secLow = (entry.keysecondary || []).map((k) => k.toLowerCase());
    const contentLow = (entry.content || '').toLowerCase();

    let score = 0;
    for (const nm of names) {
      if (keysLow.some((k) => k === nm)) score += 8;
      else if (nm.length >= 2 && keysLow.some((k) => k.includes(nm))) score += 5;

      if (commentLow === nm) score += 6;
      else if (nm.length >= 2 && commentLow.includes(nm)) score += 4;

      if (secLow.some((k) => k === nm || (nm.length >= 2 && k.includes(nm)))) score += 2;
      if (nm.length >= 2 && contentLow.includes(nm)) score += 1;
    }
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 12).map((x) => x.entry);
  const matchedBooks = Array.from(new Set(top.map((e) => e.bookName)));
  const combinedLoreText = top
    .map((e) => `【世界书:${e.bookName} / ${e.comment || e.keys.join(',')}】\n${e.content}`)
    .join('\n\n')
    .slice(0, 8500);

  return { matchedEntries: top, combinedLoreText, matchedBooks };
}

/**
 * 纯世界书比对读取指定人物设定文本（绝不读取酒馆角色卡 description/personality/scenario）。
 */
export async function readCharacterLoreText(options = {}) {
  const targetName = typeof options.characterName === 'string' ? options.characterName.trim() : '';
  const targetKey = typeof options.characterKey === 'string' ? options.characterKey.trim() : '';
  const aliases = Array.isArray(options.aliases) ? options.aliases : [];

  const allWorldEntries = await loadAllActiveWorldInfoEntries();
  const queryName = targetName || targetKey;
  const worldMatch = findWorldInfoForCharacter(queryName, allWorldEntries, aliases);

  return {
    characterName: queryName,
    rawText: worldMatch.combinedLoreText.slice(0, 9000),
    matchedWorldCount: worldMatch.matchedEntries.length,
    matchedBooks: worldMatch.matchedBooks,
    totalWorldEntries: allWorldEntries.length,
  };
}

/**
 * 读取当前聊天的酒馆变量树（兼容 TavernHelper / MVU stat_data / chatMetadata.variables），
 * 仅用于同步已出场人物的角色卡原生属性，绝不向界面暴露未出场角色卡。
 * @returns {Record<string, any>}
 */
export function readHostVariables() {
  /** @type {Record<string, any>} */
  const merged = {};
  const ctx = getSTContext();

  try {
    const helper = typeof globalThis !== 'undefined' ? globalThis.TavernHelper : null;
    if (helper && typeof helper.getVariables === 'function') {
      const chatVars = helper.getVariables({ type: 'chat' });
      if (isPlainObject(chatVars)) Object.assign(merged, chatVars);
    }
  } catch {
    // ignore
  }

  try {
    if (isPlainObject(ctx?.chatMetadata?.variables)) {
      Object.assign(merged, ctx.chatMetadata.variables);
    } else if (isPlainObject(ctx?.chat_metadata?.variables)) {
      Object.assign(merged, ctx.chat_metadata.variables);
    }
    if (isPlainObject(ctx?.variables?.local)) {
      Object.assign(merged, ctx.variables.local);
    }
  } catch {
    // ignore
  }

  return merged;
}

export function injectDirectorPrompt(promptText, depth = 1) {
  const ctx = getSTContext();
  if (!ctx || typeof ctx.setExtensionPrompt !== 'function') return false;
  try {
    const pos = ctx.extension_prompt_types?.IN_CHAT ?? 1;
    const role = ctx.extension_prompt_roles?.SYSTEM ?? 0;
    const clean = typeof promptText === 'string' ? promptText.trim() : '';
    ctx.setExtensionPrompt(EXTENSION_PROMPT_KEY, clean, pos, depth, false, role);
    return true;
  } catch {
    return false;
  }
}

export function getSTExtensionContainer() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('extensions_settings2') || document.getElementById('extensions_settings') || null;
}

export function bindSTEvents(handlers = {}) {
  const ctx = getSTContext();
  const es = ctx?.eventSource;
  const et = ctx?.event_types;
  if (!es || typeof es.on !== 'function') return () => {};

  const bindings = [];
  const attach = (evName, fn) => {
    if (!evName || typeof fn !== 'function') return;
    try {
      es.on(evName, fn);
      bindings.push([evName, fn]);
    } catch {
      // ignore
    }
  };

  attach(et?.APP_READY || 'app_ready', handlers.onAppReady);
  attach(et?.CHAT_CHANGED || 'chat_id_changed', handlers.onChatChanged);
  attach(et?.MESSAGE_RECEIVED || 'message_received', handlers.onMessageReceived);

  return () => {
    for (const [evName, fn] of bindings) {
      try {
        if (typeof es.off === 'function') es.off(evName, fn);
        else if (typeof es.removeListener === 'function') es.removeListener(evName, fn);
      } catch {
        // ignore
      }
    }
  };
}
