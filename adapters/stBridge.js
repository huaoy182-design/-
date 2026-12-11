/**
 * @fileoverview SillyTavern 宿主桥接适配层（零相对路径 script.js 耦合，全量安全判空）。
 * 支持彻底脱离角色卡束缚：自动聚合读取酒馆全局世界书（globalSelect）、聊天绑定世界书、
 * 角色绑定世界书与内嵌 character_book，按人物名与别名精准比对匹配条目。
 */

import { isPlainObject, normalizeCharacterKey } from '../core/schema.js';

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

function normalizeRawWorldEntry(raw, bookName) {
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
    uid: String(raw.uid ?? raw.id ?? comment),
    comment,
    keys,
    keysecondary,
    content,
    constant: raw.constant === true,
  };
}

function collectActiveWorldBookNames(ctx) {
  /** @type {Set<string>} */
  const names = new Set();
  const addName = (v) => {
    if (typeof v === 'string' && v.trim()) names.add(v.trim());
  };
  const addList = (arr) => {
    if (Array.isArray(arr)) arr.forEach(addName);
  };

  if (ctx) {
    // 1. 全局已勾选世界书 (globalSelect / selected_world_info)
    addList(ctx.world_info?.globalSelect);
    addList(ctx.extensionSettings?.world_info?.globalSelect);
    addList(ctx.selected_world_info);
    // 2. 当前聊天绑定的世界书
    addName(ctx.chatMetadata?.world_info);
    addName(ctx.chat_metadata?.world_info);
    // 3. 当前角色绑定的主/辅助世界书（可选补充，不强依赖角色卡）
    const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
    const curChar =
      ctx.characterId !== undefined && ctx.characterId !== null ? charList[ctx.characterId] : null;
    addName(curChar?.data?.extensions?.world);
    const extraWorlds = ctx.extensionSettings?.world_info?.charLore;
    if (Array.isArray(extraWorlds) && curChar?.avatar) {
      for (const item of extraWorlds) {
        if (item && item.name === curChar.avatar && Array.isArray(item.extraBooks)) {
          addList(item.extraBooks);
        }
      }
    }
  }

  if (typeof globalThis !== 'undefined' && Array.isArray(globalThis.selected_world_info)) {
    addList(globalThis.selected_world_info);
  }

  // 4. DOM 只读兜底：读取酒馆世界书多选框中当前已选中的世界书名
  if (typeof document !== 'undefined') {
    try {
      const sel = document.getElementById('world_info');
      if (sel && 'selectedOptions' in sel) {
        for (const opt of Array.from(/** @type {HTMLSelectElement} */ (sel).selectedOptions || [])) {
          addName(opt.textContent);
        }
      }
    } catch {
      // ignore
    }
  }

  return Array.from(names);
}

async function fetchWorldBookByName(ctx, bookName) {
  // 途径 1：官方 SillyTavern.getContext().loadWorldInfo(name)
  if (ctx && typeof ctx.loadWorldInfo === 'function') {
    try {
      const data = await ctx.loadWorldInfo(bookName);
      if (data && isPlainObject(data.entries)) return Object.values(data.entries);
      if (data && Array.isArray(data.entries)) return data.entries;
    } catch {
      // fallback
    }
  }

  // 途径 2：TavernHelper / JS-Slash-Runner（若用户安装了酒馆助手）
  if (typeof globalThis !== 'undefined' && typeof globalThis.TavernHelper?.getLorebookEntries === 'function') {
    try {
      const arr = await globalThis.TavernHelper.getLorebookEntries(bookName);
      if (Array.isArray(arr)) return arr;
    } catch {
      // fallback
    }
  }

  // 途径 3：官方后端接口 POST /api/worldinfo/get（仅浏览器 HTTP 环境）
  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    try {
      const headers =
        ctx && typeof ctx.getRequestHeaders === 'function'
          ? ctx.getRequestHeaders()
          : { 'Content-Type': 'application/json' };
      const resp = await fetch('/api/worldinfo/get', {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: bookName }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && isPlainObject(data.entries)) return Object.values(data.entries);
        if (data && Array.isArray(data.entries)) return data.entries;
      }
    } catch {
      // ignore
    }
  }

  return [];
}

/**
 * 聚合读取酒馆中当前全部可用世界书条目（全局世界书 + 聊天绑定世界书 + 角色绑定/内嵌世界书），
 * 完全不依赖单一角色卡！
 */
export async function loadAllActiveWorldInfoEntries() {
  const ctx = getSTContext();
  /** @type {Array<{ bookName: string, uid: string, comment: string, keys: string[], keysecondary: string[], content: string, constant: boolean }>} */
  const allEntries = [];
  const seenKey = new Set();

  const pushNormalized = (raw, bookName) => {
    const norm = normalizeRawWorldEntry(raw, bookName);
    if (!norm) return;
    const sig = `${norm.bookName}::${norm.uid}::${norm.content.slice(0, 40)}`;
    if (seenKey.has(sig)) return;
    seenKey.add(sig);
    allEntries.push(norm);
  };

  // 1. 加载全部外部激活世界书
  const bookNames = collectActiveWorldBookNames(ctx);
  if (bookNames.length > 0) {
    const fetchedList = await Promise.all(bookNames.map((bn) => fetchWorldBookByName(ctx, bn)));
    for (let i = 0; i < bookNames.length; i += 1) {
      for (const raw of fetchedList[i]) {
        pushNormalized(raw, bookNames[i]);
      }
    }
  }

  // 2. 兼容收集当前会话内嵌的 character_book 条目（即使角色卡是世界观卡，里面的 NPC 词条也能被比对到！）
  if (ctx) {
    const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
    const curChar =
      ctx.characterId !== undefined && ctx.characterId !== null ? charList[ctx.characterId] : null;
    const charBook = curChar?.data?.character_book || curChar?.character_book;
    const embedded = Array.isArray(charBook?.entries)
      ? charBook.entries
      : isPlainObject(charBook?.entries)
        ? Object.values(charBook.entries)
        : [];
    for (const raw of embedded) {
      pushNormalized(raw, charBook?.name || '内嵌世界书');
    }
  }

  return allEntries;
}

/**
 * 按新出现的人物名与别名，在全部世界书条目中精准比对并筛选出属于该人物的设定文本。
 * @param {string} characterName
 * @param {Array<any>} allEntries
 * @param {string[]} [aliases=[]]
 */
export function findWorldInfoForCharacter(characterName, allEntries, aliases = []) {
  const names = [characterName, ...(Array.isArray(aliases) ? aliases : [])]
    .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : ''))
    .filter((s) => s.length >= 2);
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
      if (keysLow.some((k) => k === nm || k.includes(nm) || nm.includes(k))) score += 5;
      if (commentLow.includes(nm)) score += 4;
      if (secLow.some((k) => k === nm || k.includes(nm))) score += 2;
      if (contentLow.includes(nm)) score += 1;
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
 * 综合比对世界书（主）与可选角色卡（辅）读取指定人物设定文本：
 * 即使该人物在角色卡中完全不存在，也能单靠世界书完整提取设定！
 */
export async function readCharacterLoreText(options = {}) {
  const ctx = getSTContext();
  const targetName = typeof options.characterName === 'string' ? options.characterName.trim() : '';
  const targetKey = typeof options.characterKey === 'string' ? options.characterKey.trim() : '';
  const aliases = Array.isArray(options.aliases) ? options.aliases : [];

  const allWorldEntries = await loadAllActiveWorldInfoEntries();
  const queryName = targetName || targetKey;
  const worldMatch = findWorldInfoForCharacter(queryName, allWorldEntries, aliases);

  const parts = [];
  if (worldMatch.combinedLoreText) {
    parts.push(worldMatch.combinedLoreText);
  }

  // 仅当目标人物名与当前某个角色卡本身匹配时，顺带补充该角色卡基础描述（绝不强绑角色卡）
  if (ctx) {
    const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
    const wantLow = queryName.toLowerCase();
    const matchedCard =
      charList.find(
        (c) =>
          (typeof c?.avatar === 'string' && c.avatar.toLowerCase() === wantLow) ||
          (typeof c?.name === 'string' && c.name.toLowerCase() === wantLow),
      ) || null;

    if (matchedCard) {
      const pushField = (label, val) => {
        if (typeof val === 'string' && val.trim()) parts.push(`【${label}】\n${val.trim()}`);
      };
      pushField('角色描述', matchedCard.description || matchedCard.data?.description);
      pushField('性格设定', matchedCard.personality || matchedCard.data?.personality);
      pushField('场景背景', matchedCard.scenario || matchedCard.data?.scenario);
    }
  }

  return {
    characterName: queryName,
    rawText: parts.join('\n\n').slice(0, 9000),
    matchedWorldCount: worldMatch.matchedEntries.length,
    matchedBooks: worldMatch.matchedBooks,
  };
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
