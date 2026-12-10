/**
 * @fileoverview HumanPulse SillyTavern 宿主安全桥接层。
 * 零相对路径耦合（绝不 import script.js），兼容单聊、群聊、角色卡与世界书（World Info）读取。
 */

import { clamp, normalizeCharacterKey } from '../core/schema.js';

export const PULSE_PROMPT_KEY = 'humanpulse_director';

function toStr(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}

/**
 * 安全获取 SillyTavern 上下文。
 * @returns {Record<string, any> | null}
 */
export function getSTContext() {
  try {
    const g = typeof globalThis !== 'undefined' ? globalThis : {};
    if (g.SillyTavern && typeof g.SillyTavern.getContext === 'function') {
      const ctx = g.SillyTavern.getContext();
      if (ctx && typeof ctx === 'object') return ctx;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 解析当前活跃角色对象。
 * @param {Record<string, any> | null} [ctxOverride]
 */
export function resolveActiveCharacterObject(ctxOverride = null) {
  const ctx = ctxOverride || getSTContext();
  if (!ctx || !Array.isArray(ctx.characters)) return null;

  const rawId = ctx.characterId;
  if (rawId === undefined || rawId === null || String(rawId).trim() === '' || String(rawId) === '-1') {
    return null;
  }
  const idx = Number(rawId);
  if (Number.isInteger(idx) && idx >= 0 && idx < ctx.characters.length) {
    const byIdx = ctx.characters[idx];
    if (byIdx && typeof byIdx === 'object') return byIdx;
  }
  const idStr = String(rawId).trim();
  return (
    ctx.characters.find((c) => c && typeof c === 'object' && (c.avatar === idStr || c.name === idStr)) ||
    null
  );
}

/**
 * 获取当前活跃角色身份（按角色卡 `avatar` 或 `name` 作为跨会话稳定角色键，实现「一个角色一个独立情绪档案」）。
 * @param {Record<string, any> | null} [ctxOverride]
 */
export function getActiveCharacterIdentity(ctxOverride = null) {
  try {
    const ctx = ctxOverride || getSTContext();
    if (!ctx) return null;

    const charObj = resolveActiveCharacterObject(ctx);
    if (charObj) {
      const characterName = toStr(charObj.name) || toStr(ctx.name2) || '未命名角色';
      const characterId = toStr(charObj.avatar) || characterName;
      const characterKey = normalizeCharacterKey(characterId);
      return {
        characterKey,
        characterId,
        characterName,
        chatId: toStr(ctx.chatId) || 'default',
      };
    }

    // 群聊模式：若无单一 characterId，尝试读取群成员首位或当前发言角色
    const groupId = toStr(ctx.groupId);
    if (groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find((g) => g && toStr(g.id) === groupId);
      const firstMemberAvatar = Array.isArray(grp?.members) ? toStr(grp.members[0]) : '';
      if (firstMemberAvatar) {
        const memberObj = ctx.characters.find((c) => c && toStr(c.avatar) === firstMemberAvatar);
        const characterName = toStr(memberObj?.name) || firstMemberAvatar;
        return {
          characterKey: normalizeCharacterKey(firstMemberAvatar),
          characterId: firstMemberAvatar,
          characterName,
          chatId: toStr(ctx.chatId) || `group_${groupId}`,
          isGroup: true,
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * 列出酒馆当前已知的所有角色摘要（供多角色在场自动识别与手动添加面板使用）。
 * @param {Record<string, any> | null} [ctxOverride]
 */
export function listAvailableSTCharacters(ctxOverride = null) {
  try {
    const ctx = ctxOverride || getSTContext();
    if (!ctx || !Array.isArray(ctx.characters)) return [];
    const out = [];
    for (const c of ctx.characters) {
      if (!c || typeof c !== 'object') continue;
      const characterName = toStr(c.name);
      if (!characterName) continue;
      const characterId = toStr(c.avatar) || characterName;
      out.push({
        characterKey: normalizeCharacterKey(characterId),
        characterId,
        characterName,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 提取近期聊天消息列表（带说话人 `name` 字段，方便多角色对话识别谁在场）。
 * @param {number} [limit=6]
 * @param {{ chatOverride?: unknown[], contextOverride?: Record<string, any> | null }} [options={}]
 */
export function getRecentMessages(limit = 6, options = {}) {
  try {
    const safeLimit = Math.round(clamp(limit, 1, 50, 6));
    const ctx = options?.contextOverride || getSTContext();
    const rawChat = Array.isArray(options?.chatOverride)
      ? options.chatOverride
      : Array.isArray(ctx?.chat)
        ? ctx.chat
        : [];

    const out = [];
    for (const item of rawChat) {
      if (!item || typeof item !== 'object') continue;
      if (item.is_system === true || item.extra?.isSmallSys === true) continue;
      if (typeof item.role === 'string' && item.role.toLowerCase() === 'system') continue;
      const content = toStr(item.mes) || toStr(item.content);
      if (!content) continue;
      const isUser =
        item.is_user === true ||
        (typeof item.role === 'string' && item.role.toLowerCase() === 'user');
      const speaker = toStr(item.name) || (isUser ? 'User' : toStr(ctx?.name2) || 'Assistant');
      out.push({
        role: isUser ? 'user' : 'assistant',
        name: speaker,
        content,
      });
    }
    return out.slice(-safeLimit);
  } catch {
    return [];
  }
}

/**
 * 读取指定角色（默认当前活跃角色）的角色卡与关联世界书（World Info / Lorebook）设定原文。
 * @param {{ characterKey?: string, contextOverride?: Record<string, any> | null }} [options={}]
 */
export async function readCharacterLoreText(options = {}) {
  try {
    const ctx = options?.contextOverride || getSTContext();
    if (!ctx) return null;

    let charObj = null;
    if (options?.characterKey && Array.isArray(ctx.characters)) {
      const target = normalizeCharacterKey(options.characterKey);
      charObj =
        ctx.characters.find(
          (c) =>
            c &&
            (normalizeCharacterKey(c.avatar) === target ||
              normalizeCharacterKey(c.name) === target),
        ) || null;
    }
    if (!charObj) {
      charObj = resolveActiveCharacterObject(ctx);
    }
    if (!charObj) return null;

    const dataBlock = charObj.data && typeof charObj.data === 'object' ? charObj.data : {};
    const characterName = toStr(charObj.name) || toStr(dataBlock.name) || '角色';
    const description = toStr(charObj.description) || toStr(dataBlock.description);
    const personality = toStr(charObj.personality) || toStr(dataBlock.personality);
    const scenario = toStr(charObj.scenario) || toStr(dataBlock.scenario);

    const loreLines = [];
    const collectEntries = (rawEntries, filterByName = false) => {
      const arr = Array.isArray(rawEntries)
        ? rawEntries
        : rawEntries && typeof rawEntries === 'object'
          ? Object.values(rawEntries)
          : [];
      for (const e of arr) {
        if (!e || typeof e !== 'object') continue;
        if (e.disable === true || e.disabled === true || e.enabled === false) continue;
        const content = toStr(e.content);
        if (!content) continue;
        const title = toStr(e.comment) || toStr(e.name) || '设定';
        const keys = []
          .concat(Array.isArray(e.keys) ? e.keys : [])
          .concat(Array.isArray(e.key) ? e.key : [])
          .map(toStr)
          .filter(Boolean);
        if (filterByName && e.constant !== true && characterName) {
          const hay = `${title} ${keys.join(' ')} ${content}`.toLowerCase();
          if (!hay.includes(characterName.toLowerCase())) continue;
        }
        loreLines.push(`- [${title}]：${content}`);
      }
    };

    const embedded = dataBlock.character_book || charObj.character_book;
    if (embedded && typeof embedded === 'object') {
      collectEntries(embedded.entries, false);
    }

    const worldNames = new Set();
    const wMain = toStr(dataBlock?.extensions?.world);
    if (wMain) worldNames.add(wMain);
    if (Array.isArray(dataBlock?.extensions?.extra_worlds)) {
      for (const w of dataBlock.extensions.extra_worlds) {
        if (toStr(w)) worldNames.add(toStr(w));
      }
    }
    const chatW = toStr(ctx.chatMetadata?.world_info) || toStr(ctx.chat_metadata?.world_info);
    if (chatW) worldNames.add(chatW);

    for (const wName of worldNames) {
      let worldData = null;
      if (typeof ctx.loadWorldInfo === 'function') {
        worldData = await ctx.loadWorldInfo(wName).catch(() => null);
      } else if (typeof globalThis.loadWorldInfo === 'function') {
        worldData = await globalThis.loadWorldInfo(wName).catch(() => null);
      } else if (ctx.worldInfo?.[wName]) {
        worldData = ctx.worldInfo[wName];
      }
      if (worldData && worldData.entries) {
        collectEntries(worldData.entries, true);
      }
    }

    const parts = [];
    if (description) parts.push(`【角色描述】\n${description}`);
    if (personality) parts.push(`【性格特征】\n${personality}`);
    if (scenario) parts.push(`【情境】\n${scenario}`);
    if (loreLines.length > 0) parts.push(`【世界书设定】\n${loreLines.slice(0, 14).join('\n')}`);

    const rawText = parts.join('\n\n').slice(0, 5000);
    return {
      characterName,
      rawText,
      loreCount: loreLines.length,
    };
  } catch {
    return null;
  }
}

/**
 * 向酒馆注入情绪表演导演提示词（深度 1，紧贴最新一轮回复前，对主模型控制力最强）。
 * @param {string} promptText
 * @param {number} [depth=1]
 */
export function injectDirectorPrompt(promptText, depth = 1) {
  try {
    const ctx = getSTContext();
    const fn =
      (ctx && typeof ctx.setExtensionPrompt === 'function' && ctx.setExtensionPrompt) ||
      (typeof globalThis.setExtensionPrompt === 'function' && globalThis.setExtensionPrompt) ||
      null;
    if (!fn) return false;

    const text = typeof promptText === 'string' ? promptText.trim() : '';
    const pos =
      typeof ctx?.extension_prompt_types?.IN_CHAT === 'number'
        ? ctx.extension_prompt_types.IN_CHAT
        : 1;
    const role =
      typeof ctx?.extension_prompt_roles?.SYSTEM === 'number'
        ? ctx.extension_prompt_roles.SYSTEM
        : 0;
    fn(PULSE_PROMPT_KEY, text, pos, Math.round(clamp(depth, 0, 10, 1)), false, role);
    return true;
  } catch {
    return false;
  }
}

/**
 * 安全监听酒馆生命周期事件。
 */
export function bindSTEvents(handlers = {}) {
  const bound = [];
  try {
    const ctx = getSTContext();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (!es || typeof es.on !== 'function' || !et) return () => {};

    const pairs = [
      ['APP_READY', handlers.onAppReady],
      ['MESSAGE_RECEIVED', handlers.onMessageReceived],
      ['CHAT_CHANGED', handlers.onChatChanged],
      ['CHARACTER_SELECTED', handlers.onChatChanged],
    ];

    for (const [key, fn] of pairs) {
      if (typeof fn !== 'function') continue;
      const evt = et[key];
      if (typeof evt !== 'string' || !evt) continue;
      const wrapped = (...args) => {
        try {
          const r = fn(...args);
          if (r && typeof r.catch === 'function') r.catch(() => {});
        } catch {
          // 隔离异常
        }
      };
      es.on(evt, wrapped);
      bound.push({ evt, wrapped });
    }

    return () => {
      for (const { evt, wrapped } of bound) {
        try {
          if (typeof es.removeListener === 'function') es.removeListener(evt, wrapped);
          else if (typeof es.off === 'function') es.off(evt, wrapped);
        } catch {
          // ignore
        }
      }
    };
  } catch {
    return () => {};
  }
}

export function getSTExtensionContainer() {
  if (typeof document === 'undefined') return null;
  return (
    document.getElementById('extensions_settings2') ||
    document.getElementById('extensions_settings') ||
    null
  );
}
