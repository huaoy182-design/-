/**
 * @fileoverview SillyTavern 宿主桥接适配层（零相对路径 script.js 耦合，全量安全判空）。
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
    const text = typeof msg.mes === 'string' ? msg.mes.trim() : typeof msg.content === 'string' ? msg.content.trim() : '';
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

export async function readCharacterLoreText(options = {}) {
  const ctx = getSTContext();
  if (!ctx) return { characterName: '', rawText: '' };

  const charList = Array.isArray(ctx.characters) ? ctx.characters : [];
  let targetObj = null;
  if (options.characterKey) {
    const want = String(options.characterKey).toLowerCase();
    targetObj =
      charList.find(
        (c) =>
          (typeof c?.avatar === 'string' && c.avatar.toLowerCase() === want) ||
          (typeof c?.name === 'string' && c.name.toLowerCase() === want),
      ) || null;
  }
  if (!targetObj && ctx.characterId !== undefined && ctx.characterId !== null) {
    targetObj = charList[ctx.characterId] || null;
  }
  if (!targetObj) return { characterName: '', rawText: '' };

  const parts = [];
  const name = typeof targetObj.name === 'string' ? targetObj.name.trim() : '';
  const pushField = (label, val) => {
    if (typeof val === 'string' && val.trim()) parts.push(`【${label}】\n${val.trim()}`);
  };

  pushField('角色名', name);
  pushField('角色描述', targetObj.description || targetObj.data?.description);
  pushField('性格设定', targetObj.personality || targetObj.data?.personality);
  pushField('场景背景', targetObj.scenario || targetObj.data?.scenario);
  pushField('开场白', targetObj.first_mes || targetObj.data?.first_mes);
  pushField('对话示例', targetObj.mes_example || targetObj.data?.mes_example);
  pushField('作者备注', targetObj.data?.creator_notes || targetObj.creatorcomment);

  const charBook = targetObj.data?.character_book || targetObj.character_book;
  const rawEntries = Array.isArray(charBook?.entries)
    ? charBook.entries
    : isPlainObject(charBook?.entries)
      ? Object.values(charBook.entries)
      : [];
  for (const entry of rawEntries.slice(0, 24)) {
    if (!entry || entry.enabled === false) continue;
    const title = entry.comment || entry.name || (Array.isArray(entry.keys) ? entry.keys.join(',') : '');
    const body = typeof entry.content === 'string' ? entry.content.trim() : '';
    if (body) parts.push(`【世界书:${title || '设定'}】\n${body}`);
  }

  return { characterName: name, rawText: parts.join('\n\n').slice(0, 9000) };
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
