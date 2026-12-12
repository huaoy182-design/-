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
    const parsedTs =
      typeof msg.send_date === 'number' && Number.isFinite(msg.send_date)
        ? msg.send_date
        : typeof msg.send_date === 'string' && msg.send_date.trim()
          ? Date.parse(msg.send_date) || 0
          : 0;
    out.push({
      role: msg.is_user === true || msg.role === 'user' ? 'user' : 'assistant',
      name: typeof msg.name === 'string' ? msg.name.trim() : '',
      content: text,
      messageIndex: i,
      timestamp: parsedTs,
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

const COMMENT_META_PREFIX_RE =
  /^(?:人物详情|角色详情|人物介绍|角色介绍|人物设定|角色设定|人物档案|角色档案|人物简介|角色简介|NPC档案|NPC设定|人物|角色|NPC)[\s:：\-—_·|/]+/i;
const RELATION_OF_TARGET_RE =
  /(?:的|之)?(?:母亲|父亲|妈妈|爸爸|娘亲|爹爹|母|父|哥哥|姐姐|弟弟|妹妹|师父|师尊|师傅|师兄|师姐|师弟|师妹|徒弟|妻子|丈夫|夫人|女儿|儿子|闺蜜|好友|朋友|敌人|宿敌|上司|下属|侍女|丫鬟|保镖|管家)$/;
const OTHER_KINSHIP_TITLE_RE =
  /^(?:母亲|父亲|妈妈|爸爸|娘亲|爹爹|母后|父皇|师父|师尊|师傅|掌门|长老|宗主|.+母|.+父|.+的(?:母亲|父亲|妈妈|爸爸|师父|师尊|哥哥|姐姐|弟弟|妹妹|女儿|儿子|闺蜜|朋友))$/;

function stripCommentPrefix(raw) {
  let s = String(raw || '').trim();
  for (let i = 0; i < 3; i += 1) {
    const next = s.replace(COMMENT_META_PREFIX_RE, '').trim();
    if (next === s) break;
    s = next;
  }
  return s.replace(/^[【\[\(（]+|[】\]\)）]+$/g, '').trim();
}

/**
 * 判定某条世界书词条对于目标人物来说是「本人主词条（primary）」还是「关联他人词条（related）」。
 * 彻底防止母亲词条（keys 含女儿名）或「XX的母亲」把他人性格/创伤混入本人底色与叙事身份！
 */
function classifyWorldEntryOwnership(entry, namesLow) {
  const rawComment = String(entry.comment || '').trim();
  const cleanComment = stripCommentPrefix(rawComment);
  const commentLow = cleanComment.toLowerCase();
  const keysLow = (entry.keys || []).map((k) => String(k || '').trim().toLowerCase()).filter(Boolean);
  const firstKeyLow = keysLow[0] || '';

  // 1) 若标题形如「苏灿灿的母亲」「柳如烟（苏灿灿的母亲）」，明确归属他人 -> related
  for (const nm of namesLow) {
    if (commentLow.includes(nm)) {
      const idx = commentLow.indexOf(nm);
      const after = commentLow.slice(idx + nm.length).replace(/[）\)\s]+/g, '');
      const before = commentLow.slice(0, idx).replace(/[（\(\s]+/g, '');
      if (RELATION_OF_TARGET_RE.test(after) || (before.length >= 2 && /[（\(]/.test(cleanComment))) {
        return 'related';
      }
      // 标题包含本人名且并非「X的母亲/师父」等他人关系标题（兼容「合欢宗·苏灿灿」「角色-苏灿灿」等前缀）-> primary
      return 'primary';
    }
  }

  // 2) 若标题明显是另一个人名/亲属称谓（不含目标人物名），直接归类为关联他人词条 -> related
  if (cleanComment && !namesLow.some((nm) => commentLow.includes(nm))) {
    if (OTHER_KINSHIP_TITLE_RE.test(cleanComment) || /^[\u4e00-\u9fa5A-Za-z·]{2,6}$/.test(cleanComment)) {
      return 'related';
    }
  }

  // 3) 若主关键词 keys[0] 直接命中目标人物名 -> primary；若 keys[0] 是别人、目标人物只是排在后面的副触发词 -> related
  if (firstKeyLow) {
    if (namesLow.some((nm) => firstKeyLow === nm || (nm.length >= 2 && firstKeyLow.includes(nm) && !RELATION_OF_TARGET_RE.test(firstKeyLow)))) {
      return 'primary';
    }
    if (keysLow.slice(1).some((k) => namesLow.some((nm) => k === nm || (nm.length >= 2 && k.includes(nm))))) {
      return 'related';
    }
  }

  // 4) 兜底：若标题未指明别人且内容里目标人物高频作为主语出现，仍归为 primary，否则 related
  return 'related';
}

/**
 * 按新出现的人物名与别名，在全部世界书条目中精准比对并拆分：
 * - `primaryEntries`：属于该人物本人的核心设定词条（性格底色与第1~4层唯一依据）；
 * - `relatedEntries`：属于关联他人（如母亲/师父/朋友）的词条，仅用于第5层人际生态参考，严禁串人！
 *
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
    return {
      matchedEntries: [],
      primaryEntries: [],
      relatedEntries: [],
      primaryLoreText: '',
      relatedLoreText: '',
      combinedLoreText: '',
      matchedBooks: [],
    };
  }

  const scoredPrimary = [];
  const scoredRelated = [];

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
      const ownership = classifyWorldEntryOwnership(entry, names);
      if (ownership === 'primary') scoredPrimary.push({ entry, score });
      else scoredRelated.push({ entry, score });
    }
  }

  scoredPrimary.sort((a, b) => b.score - a.score);
  scoredRelated.sort((a, b) => b.score - a.score);

  const primaryEntries = scoredPrimary.slice(0, 8).map((x) => x.entry);
  const relatedEntries = scoredRelated.slice(0, 4).map((x) => x.entry);
  const matchedEntries = [...primaryEntries, ...relatedEntries];
  const matchedBooks = Array.from(new Set(matchedEntries.map((e) => e.bookName)));

  const fmtEntry = (e) => `【世界书:${e.bookName} / ${e.comment || e.keys.join(',')}】\n${e.content}`;
  const primaryLoreText = primaryEntries.map(fmtEntry).join('\n\n').slice(0, 7000);
  const relatedLoreText = relatedEntries.map(fmtEntry).join('\n\n').slice(0, 1500);
  const combinedLoreText = [primaryLoreText, relatedLoreText].filter(Boolean).join('\n\n').slice(0, 8500);

  return {
    matchedEntries,
    primaryEntries,
    relatedEntries,
    primaryLoreText,
    relatedLoreText,
    combinedLoreText,
    matchedBooks,
  };
}

/**
 * 纯世界书比对读取指定人物设定文本（绝不读取酒馆角色卡 description/personality/scenario，
 * 且严格隔离本人主词条与关联他人词条防止串人）。
 */
export async function readCharacterLoreText(options = {}) {
  const targetName = typeof options.characterName === 'string' ? options.characterName.trim() : '';
  const targetKey = typeof options.characterKey === 'string' ? options.characterKey.trim() : '';
  const aliases = Array.isArray(options.aliases) ? options.aliases : [];

  const entries = await loadAllActiveWorldInfoEntries();
  const allWorldEntries = options.filterEntries ? options.filterEntries(entries) : entries;
  const queryName = targetName || targetKey;
  const worldMatch = findWorldInfoForCharacter(queryName, allWorldEntries, aliases);

  return {
    characterName: queryName,
    rawText: worldMatch.primaryLoreText || worldMatch.combinedLoreText.slice(0, 9000),
    primaryText: worldMatch.primaryLoreText,
    relatedText: worldMatch.relatedLoreText,
    primaryCount: worldMatch.primaryEntries.length,
    relatedCount: worldMatch.relatedEntries.length,
    matchedWorldCount: worldMatch.matchedEntries.length,
    matchedBooks: worldMatch.matchedBooks,
    totalWorldEntries: allWorldEntries.length,
  };
}

// Pull the active swipe, never merge another branch or global variables into this chat.
export async function readHostVariables() {
  const ctx = getSTContext();
  const helper = globalThis.TavernHelper;
  const mvu = globalThis.Mvu;
  const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
  const group = ctx?.groupId ?? ctx?.group_id;
  const singleName = group != null && group !== '' ? '' : getActiveCharacterIdentity()?.characterName || '';
  const atlasSources = [];
  const reads = [];
  function collect(scope, provider, read, options = null) {
    const slot = { scope, provider, options, data: null,
      swipe: options?.type === 'message' ? chat[options.message_id]?.swipe_id ?? 0 : null };
    atlasSources.push(slot);
    try {
      const result = read();
      if (typeof result?.then === 'function') {
        reads.push(Promise.resolve(result).then(value => { slot.data = value; }).catch(() => {}));
      } else slot.data = result;
    } catch { /* Optional extension absent or not ready. */ }
  }

  const last = chat.length - 1;
  let assistant = last;
  while (assistant >= 0 && (chat[assistant]?.is_user || chat[assistant]?.is_system || chat[assistant]?.role === 'user')) assistant--;
  for (const i of new Set([last, assistant])) {
    if (i < 0 || !chat[i] || chat[i].is_system) continue;
    const options = { type: 'message', message_id: i };
    const vars = chat[i].variables;
    const swipe = chat[i].swipe_id ?? 0;
    collect('楼层', 'helper', () => helper?.getVariables?.(options), options);
    collect('楼层', 'mvu', () => mvu?.getMvuData?.(options), options);
    collect('楼层', 'floor', () => Array.isArray(vars) || isPlainObject(vars?.[swipe]) ? vars?.[swipe] : vars, options);
    collect('楼层', 'raw', () => chat[i].extra?.variables, options);
    if (chat[i].stat_data) collect('楼层', 'raw', () => ({ stat_data: chat[i].stat_data }), options);
  }
  const chatOptions = { type: 'chat' };
  collect('聊天', 'helper', () => helper?.getVariables?.(chatOptions), chatOptions);
  collect('聊天', 'mvu', () => mvu?.getMvuData?.(chatOptions), chatOptions);
  collect('聊天', 'metadata', () => ctx?.chatMetadata?.variables ?? ctx?.chat_metadata?.variables);
  collect('聊天', 'raw', () => ctx?.variables?.local);
  if (singleName) collect('角色卡', 'helper', () => helper?.getVariables?.({ type: 'character' }));
  if (reads.length) {
    let timer;
    await Promise.race([Promise.all(reads), new Promise(resolve => { timer = setTimeout(resolve, 180); })]);
    clearTimeout(timer);
  }
  return { canUpdate: typeof helper?.updateVariablesWith === 'function', atlasSources: atlasSources.filter(s => isPlainObject(s.data) || Array.isArray(s.data)), singleName };
}

// Only called after a user confirms one concrete numeric field. Never rewrite a whole card.
export async function writeHostNumber(chatKey, item, value) {
  const helper = globalThis.TavernHelper;
  const id = item.options?.message_id;
  const swipe = item.swipe;
  const guard = () => {
    if (chatKey !== getCurrentChatKey() || (id != null && (!getSTContext()?.chat?.[id] || (getSTContext()?.chat?.[id]?.swipe_id ?? 0) !== swipe)))
      throw Error('会话或分支已切换，取消写回');
  };
  if (!item.writable || !['message','chat'].includes(item.options?.type) ||
      !Number.isFinite(value) || !helper?.updateVariablesWith) throw Error('当前来源只支持读取');
  guard();
  const read = root => item.path.reduce((v, k) =>
    v && typeof v === 'object' && Object.hasOwn(v, k) ? v[k] : undefined, root);
  const before = item.original ?? item.raw;
  const after = typeof before === 'string' ? before.replace(/[+-]?\d+(?:\.\d+)?/,String(value)) : value;
  await helper.updateVariablesWith(root => {
    guard();
    if (read(root) !== before) throw Error('卡值已变化，请重新读取');
    const copy = Array.isArray(root) ? root.slice() : { ...root };
    let node = copy;
    for (const key of item.path.slice(0, -1)) {
      node[key] = Array.isArray(node[key]) ? node[key].slice() : { ...node[key] };
      node = node[key];
    }
    node[item.path.at(-1)] = after;
    return copy;
  }, item.options);
  guard();
  const checked = await helper.getVariables(item.options);
  guard();
  if (read(checked) !== after) throw Error('写入后未能核对卡值，请重新读取，手动值仍保留');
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
  attach(et?.MESSAGE_SWIPED || 'message_swiped', handlers.onCardUpdated);
  attach(et?.MESSAGE_EDITED || 'message_edited', handlers.onCardUpdated);
  attach(globalThis.Mvu?.events?.VARIABLE_UPDATE_ENDED || 'mag_variable_update_ended', handlers.onCardUpdated);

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
