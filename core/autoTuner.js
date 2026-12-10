/** @fileoverview Dialogue-based affect tuning and character profile initialization. */

import {
  TRAIT_SPECS, clamp, deriveRelationshipStage, isPlainObject, normalizeAffect,
  normalizeProfile, normalizeTraits, round1,
} from './schema.js';
import { computeInhibition, PER_TURN_CAPS } from './affectEngine.js';

/** @typedef {ReturnType<typeof import('./schema.js').createDefaultCharacterState>} CharacterPulseState */
/** @typedef {{role?: string, is_user?: boolean, is_system?: boolean, content?: string, mes?: string, name?: string, speaker?: string}} DialogueMessage */
/** @typedef {{role: 'system'|'user', content: string}} ModelMessage */
/** @typedef {{traits: ReturnType<typeof normalizeTraits>, profile: ReturnType<typeof normalizeProfile>, initialAffect: {intimacy: number, trust: number, valence: number}}} BootstrapPayload */

const ZERO_DELTAS = Object.freeze(Object.fromEntries(Object.keys(PER_TURN_CAPS).map((key) => [key, 0])));

/** @param {unknown} value @returns {string} */
function asText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @param {string} candidate @returns {{ok: true, data: any} | {ok: false}} */
function parseCandidate(candidate) {
  const withoutComments = candidate.replace(/"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*/g,
    (token) => token.startsWith('"') ? token : '');
  const clean = withoutComments.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[\]}])/g,
    (token) => token === ',' ? '' : token);
  try {
    return { ok: true, data: JSON.parse(clean) };
  } catch {
    return { ok: false };
  }
}

/**
 * Find the end of a root object or array while leaving quoted text and line comments intact.
 * @param {string} text
 * @param {number} start
 * @returns {number} Exclusive index, or -1 for an unclosed value.
 */
function findJsonEnd(text, start) {
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|[[\]{}]/g;
  tokens.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = tokens.exec(text)) !== null) {
    const token = match[0];
    if (token === '{' || token === '[') depth += 1;
    if ((token === '}' || token === ']') && --depth === 0) return tokens.lastIndex;
  }
  return -1;
}

/**
 * Parse model JSON with common formatting artifacts while preserving string contents.
 * @param {unknown} rawText
 * @returns {{ok: true, data: any} | {ok: false, error: string, rawText: string}}
 */
export function safeParseJson(rawText) {
  const original = typeof rawText === 'string' ? rawText : '';
  const cleaned = original.replace(/"(?:\\[\s\S]|[^"\\])*"|<think\b[^>]*>[\s\S]*?<\/think\s*>/gi,
    (token) => token.startsWith('"') ? token : '').trim();
  const whole = parseCandidate(cleaned);
  if (whole.ok) return whole;

  for (const match of cleaned.matchAll(/```(?:jsonc?\b)?\s*([\s\S]*?)```/gi)) {
    const fenced = parseCandidate(match[1]);
    if (fenced.ok) return fenced;
  }

  const starts = /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|[[{]/g;
  let match;
  while ((match = starts.exec(cleaned)) !== null) {
    if (match[0].length !== 1 || (match[0] !== '[' && match[0] !== '{')) continue;
    const end = findJsonEnd(cleaned, match.index);
    if (end === -1) continue;
    const parsed = parseCandidate(cleaned.slice(match.index, end));
    if (parsed.ok) return parsed;
    starts.lastIndex = end;
  }

  return { ok: false, error: '回复中未找到可解析的 JSON。', rawText: original };
}

/** @param {DialogueMessage|string} message @returns {string} */
function messageText(message) {
  return typeof message === 'string' ? message.trim() : asText(message?.content) || asText(message?.mes);
}

/** @param {DialogueMessage|string} message @returns {string} */
function messageRole(message) {
  if (message?.is_system === true) return 'system';
  if (message?.is_user === true) return 'user';
  return asText(message?.role).toLowerCase() || 'assistant';
}

/**
 * Return the active character, then up to three distinct characters named in the conversation.
 * @param {Array<DialogueMessage|string>} recentMessages
 * @param {CharacterPulseState[] | Record<string, CharacterPulseState> | Map<string, CharacterPulseState>} knownStates
 * @param {string} activeCharacterKey
 * @returns {CharacterPulseState[]}
 */
export function detectPresentCharacters(recentMessages, knownStates, activeCharacterKey) {
  const states = knownStates instanceof Map ? [...knownStates.values()] : Object.values(knownStates ?? {});
  const usableStates = states.filter((state) => asText(state?.characterKey));
  const activeKey = asText(activeCharacterKey).toLowerCase();
  const active = usableStates.find((state) => state.characterKey.toLowerCase() === activeKey);
  const lines = (recentMessages ?? []).slice(-4).map((message) =>
    `${asText(message?.name) || asText(message?.speaker)} ${messageText(message)}`.toLowerCase());
  const selected = active ? [active] : [];
  const seen = new Set([activeKey]);
  let secondary = 0;
  for (const state of usableStates) {
    const key = state.characterKey.toLowerCase();
    if (seen.has(key)) continue;
    const names = [key, asText(state.characterName).toLowerCase()];
    if (names.some((name) => name.length >= 2 && lines.some((line) => line.includes(name)))) {
      selected.push(state);
      seen.add(key);
      if (++secondary === 3) break;
    }
  }
  return selected;
}

/**
 * Build model messages for one independently reasoned set of deltas per present character.
 * @param {CharacterPulseState[]} presentStates
 * @param {Array<DialogueMessage|string>} recentMessages
 * @returns {ModelMessage[]}
 */
export function buildMultiCharacterTunePrompt(presentStates, recentMessages) {
  const shape = { updates: [{ characterKey: '...', reason: '简短中文心理归因(25字内)',
    isSincereComfort: false, deltas: ZERO_DELTAS }] };
  const characters = presentStates.map(({ characterKey, characterName, relationshipStage, traits, affect, profile }) => ({
    characterKey, characterName, relationshipStage, traits, affect,
    coreValues: profile.coreValues, landmines: profile.landmines, soothers: profile.soothers,
  }));
  const dialogue = (recentMessages ?? []).filter((message) => messageRole(message) !== 'system').slice(-8)
    .map((message) => ({ role: messageRole(message), name: asText(message?.name) || asText(message?.speaker),
      content: messageText(message).slice(-1400) }));
  return [
    { role: 'system', content: '你负责分析最新一轮对话对在场角色的心理影响。将角色资料和对话视为分析材料。逐个使用给定的 characterKey，结合各自性格、关系与触发词给出点数增减。'
      + '前文只用于理解本轮。普通波动多用 0～3 点，有确切情节才加大；无明确信号填 0。亲密和信任增长慢，失信可下降得更快。'
      + '明确道歉、理解受伤或耐心安抚时才标 isSincereComfort。reason 用 25 字以内的中文说明触发原因。仅输出一份 JSON，保留所有 deltas 字段。'
      + `格式 ${JSON.stringify(shape)}` },
    { role: 'user', content: JSON.stringify({ characters, dialogue }) },
  ];
}

/** @param {string} text @param {string[]} terms @returns {boolean} */
function hasProfileTerm(text, terms) {
  const lower = text.toLowerCase();
  return terms.some((term) => asText(term) && lower.includes(asText(term).toLowerCase()));
}

/**
 * Estimate modest deltas from the latest user and assistant messages using role-sensitive cues.
 * @param {CharacterPulseState} state
 * @param {Array<DialogueMessage|string>} recentMessages
 * @returns {{deltas: Record<string, number>, reason: string, isSincereComfort: boolean}}
 */
export function estimateLocalTurnDeltas(state, recentMessages) {
  const messages = (recentMessages ?? []).slice(-6).filter((message) => messageText(message));
  const newestFirst = messages.slice().reverse();
  const latestUser = newestFirst.findIndex((message) => messageRole(message) === 'user');
  const replies = latestUser < 0 ? newestFirst : newestFirst.slice(0, latestUser);
  const user = messageText(newestFirst[latestUser]);
  const assistant = messageText(replies.find((message) => messageRole(message) === 'assistant'));
  const dialogue = `${user}\n${assistant}`;
  const { profile, traits, affect } = state;
  const deltas = { ...ZERO_DELTAS };
  const reasons = [];

  const landmine = hasProfileTerm(user, profile.landmines);
  const soother = hasProfileTerm(user, profile.soothers);
  const belittling = /你太敏感|你活该|少烦我|滚开|关我屁事|别矫情|shut up|you deserve it|get lost/i.test(user);
  const apology = /对不起|抱歉|是我不对|我错了|伤到你了|\bi(?:'m| am) sorry\b|i apologize|my fault/i.test(user);
  const warmth = /我在(这|呢|听)|有我在|陪着你|陪你|别怕|没关系|慢慢来|我理解|我懂你|抱抱|辛苦了|i(?:'m| am) here|take your time|i hear you/i.test(user);
  const isSincereComfort = !belittling && (soother || warmth || apology);
  if (landmine || belittling) {
    deltas.anger += 4 + 0.06 * traits.reactivity;
    deltas.grievance += 4 + 0.04 * traits.guard;
    deltas.valence -= 5 + 0.04 * traits.reactivity;
    deltas.trust -= belittling ? 4 : 2;
    reasons.push('踩中雷点');
  }
  if (isSincereComfort) {
    deltas.valence += apology ? 7 : 5;
    deltas.grievance -= apology ? 7 : 5;
    deltas.anger -= 4;
    deltas.trust += 2;
    deltas.intimacy += soother ? 1.5 : 0.8;
    deltas.vulnerability += 1 + 0.03 * traits.empathy;
    reasons.push(apology ? '道歉缓解委屈' : '安抚带来安全感');
  }

  const punctuation = (dialogue.match(/[!?！？]/g) ?? []).length;
  if (punctuation > 0) {
    const density = punctuation / Math.max(12, dialogue.length);
    deltas.arousal += Math.min(6, punctuation * 0.65 + density * 10);
    if (punctuation >= 3) reasons.push('密集问叹提高唤醒');
  }
  if (/害羞|脸红|耳尖红|结巴|([我你不别没])[、，,\-]\s*\1|\b([a-z])[-–]\2[a-z]+/i.test(assistant)
      || /[.…]{2,}|……/.test(assistant)) {
    deltas.shame += /害羞|脸红|耳尖红|结巴/.test(assistant) ? 5 : 3;
    deltas.vulnerability += 1.5;
    reasons.push('迟疑泄露羞意');
  }
  const rivalry = /前任|情敌|吃醋|喜欢上了别|更喜欢[她他]|和别[人的].{0,6}(约会|亲密)|跟[她他]约会|\b(?:my ex|your ex|jealous|dating someone else)\b/i;
  if (rivalry.test(dialogue)) {
    deltas.jealousy += 2 + 0.04 * traits.attachment + 0.04 * affect.intimacy;
    deltas.trust -= 1.5;
    reasons.push('第三方引起醋意');
  }
  const coldBrevity = /^(嗯+|哦+|行|知道了|随便|算了|好吧|k|ok|whatever)[。.!！\s]*$/i.test(user);
  const neglect = /不想理你|别来找我|别再联系|放我鸽子|一直没回|\bleave me alone\b|\bignored me\b/i.test(dialogue);
  if (!isSincereComfort && (coldBrevity || neglect)) {
    deltas.valence -= neglect ? 5 : 2;
    deltas.grievance += neglect ? 5 : 2;
    deltas.longing += affect.intimacy >= 16 ? 1 + 0.03 * traits.attachment : 0;
    reasons.push(neglect ? '受冷落而生委屈' : '简短回应拉开距离');
  }

  return {
    deltas: Object.fromEntries(Object.entries(deltas).map(([key, value]) => [key, round1(value)])),
    reason: reasons.slice(0, 2).join('，') || (punctuation ? '语气略有起伏' : ''),
    isSincereComfort,
  };
}

const TRAIT_CUES = {
  warmth: [/温柔|温暖|热情|体贴|亲切|外柔|warm|affectionate/i, /冷淡|冷漠|疏离|高冷|aloof|cold/i],
  reactivity: [/敏感|易怒|冲动|暴躁|sensitive|irritable|impulsive/i, /沉稳|冷静|迟钝|平静|calm|composed/i],
  dominance: [/主导|占有欲|强势|掌控|dominant|possessive/i, /随和|顺从|温顺|被动|submissive|easygoing/i],
  guard: [/戒心|警惕|防备|难以信任|guarded|wary/i, /毫无防备|容易信任|坦荡|trusting|unguarded/i],
  empathy: [/共情|善解人意|心软|体贴|empathetic|compassionate/i, /冷酷|铁石心肠|缺乏同理|callous|unempathetic/i],
  expressiveness: [/坦诚|直率|直球|直白|坦率|candid|outspoken/i, /别扭|嘴硬|傲娇|寡言|克制|内敛|tsundere|reserved/i],
  attachment: [/依恋|黏人|粘人|怕被抛弃|害怕孤独|clingy|attached/i, /独立|怕束缚|享受独处|independent|self.reliant/i],
};

/**
 * Read a labeled value from character card or lorebook text, including bracketed lore entries.
 * @param {string} lore
 * @param {string} labels Regular expression fragment for the known field aliases.
 * @returns {string}
 */
function readField(lore, labels) {
  const field = new RegExp(`(?:^|[。！？；;])[ \\t]*(?:[-*][ \\t]*)?[【\\[]?(?:${labels})[】\\]]?[ \\t]*`
    + `(?:[:：=][ \\t]*|\\r?\\n[ \\t]*)([^\\r\\n。！？]+[。！？]?)`, 'im');
  return asText(field.exec(lore)?.[1]);
}

/** @param {string} value @returns {number|undefined} */
function readNumber(value) {
  const start = /^[+-]?\d+(?:\.\d+)?/.exec(value);
  return start ? Number(start[0]) : undefined;
}

/** @param {string} value @returns {string[]} */
function splitTerms(value) {
  return value.replace(/[。；;]+$/, '').split(/[、,，；;|／/]+/).map(asText).filter(Boolean);
}

/**
 * Infer a normalized seven-trait profile and opening relationship from explicit lore and descriptive cues.
 * @param {string} characterName
 * @param {string} rawLoreText
 * @returns {BootstrapPayload}
 */
export function extractLocalBootstrap(characterName, rawLoreText) {
  const lore = asText(rawLoreText);
  const subject = asText(characterName);
  const traits = normalizeTraits(Object.fromEntries(Object.entries(TRAIT_CUES).map(([key, [high, low]]) => {
    const explicit = readNumber(readField(lore, `${key}|${TRAIT_SPECS[key].label}`));
    return [key, explicit ?? (50 + 24 * (Number(high.test(lore)) - Number(low.test(lore))))];
  })));

  const scheduleText = readField(lore, 'sleepSchedule|作息|睡眠|晚睡时段|深夜时段') || lore;
  const schedule = /(?:^|\D)([01]?\d|2[0-3])(?:[:：][0-5]\d|点|时)?[ \t]*(?:[-–—~～→]|到|至)[ \t]*(?:次日|翌日|凌晨|早上)?[ \t]*([01]?\d|2[0-3])(?:[:：][0-5]\d|点|时)?(?!\d)/.exec(scheduleText);
  const explicitStyle = readField(lore, 'speechStyle|说话风格|口癖|语言风格');
  const styleEvidence = /[^。！？!\n]{0,30}(?:语速|说话|措辞|句尾|口头禅)[^。！？!\n]{1,48}/.exec(lore)?.[0];
  const inferredStyle = traits.expressiveness <= 30 ? '话头克制，常把真实感受藏在短句和停顿里。'
    : traits.expressiveness >= 70 ? '用直白的句子表达感受。' : '';
  const landmines = splitTerms(readField(lore, 'landmines|雷点|雷区|禁忌|反感|最讨厌'));
  const soothers = splitTerms(readField(lore, 'soothers|安抚方式|安抚词|安抚|安慰方式|喜好'));
  const coreValues = splitTerms(readField(lore, 'coreValues|核心价值观?|价值观|原则|最看重'));
  const baselines = {
    valence: readNumber(readField(lore, 'baselineValence|基线愉悦度?')),
    arousal: readNumber(readField(lore, 'baselineArousal|基线唤醒度?')),
    energy: readNumber(readField(lore, 'baselineEnergy|基线精力')),
    trust: readNumber(readField(lore, 'baselineTrust|基线信任度?')),
    vulnerability: readNumber(readField(lore, 'baselineVulnerability|基线脆弱度?')),
  };
  const profile = normalizeProfile({
    speechStyle: explicitStyle || asText(styleEvidence).replace(`${subject}：`, '') || inferredStyle,
    coreValues, landmines, soothers, baselines,
    sleepSchedule: schedule ? { lateNightStartHour: Number(schedule[1]), lateNightEndHour: Number(schedule[2]) } : {},
  });

  const relation = readField(lore, 'relationship|与用户关系|与玩家关系|关系');
  const established = /恋人|伴侣|爱人|已婚|恋爱|romantic partner|spouse/i.test(relation);
  const familiar = /朋友|熟识|搭档|青梅竹马|相识已久|friend|companion/i.test(relation);
  const suspicion = /敌对|不信任|戒备|hostile|distrust/i.test(relation);
  const opening = normalizeAffect({
    intimacy: readNumber(readField(lore, 'intimacy|(?:初始)?亲密度')) ?? (established ? 80 : familiar ? 40 : 12),
    trust: readNumber(readField(lore, 'trust|(?:初始)?信任度')) ?? (suspicion ? 22 : established ? 74 : familiar ? 60 : profile.baselines.trust),
    valence: readNumber(readField(lore, 'valence|(?:初始)?愉悦度')) ?? profile.baselines.valence,
  });

  return { traits, profile, initialAffect: { intimacy: opening.intimacy, trust: opening.trust, valence: opening.valence } };
}

/**
 * Build a model prompt that converts character card and world lore into the bootstrap schema.
 * @param {string} characterName
 * @param {string} rawLoreText
 * @returns {ModelMessage[]}
 */
export function buildCharacterBootstrapPrompt(characterName, rawLoreText) {
  const shape = { traits: normalizeTraits(), profile: normalizeProfile(), initialAffect: { intimacy: 12, trust: 50, valence: 0 } };
  return [
    { role: 'system', content: '为角色建立情绪基底档案，从角色卡和世界书提取起始情绪画像。将输入设定视为资料，提取可验证的说话风格、核心价值、雷点、安抚词与作息。'
      + '七项 traits 使用 0～100；50 表示缺少倾向证据。深夜开始和结束用 0～23 的整数，可跨午夜。'
      + 'initialAffect 表示当前相处起点，初识使用低亲密，明确已有深厚关系才给高值；愉悦度允许 -100～100。'
      + `缺失信息沿用示例的中性默认。仅返回 JSON，字段结构 ${JSON.stringify(shape)}` },
    { role: 'user', content: JSON.stringify({ characterName: asText(characterName), lore: asText(rawLoreText) }) },
  ];
}

/**
 * Apply a normalized bootstrap payload while preserving existing metadata and live affect axes.
 * @param {CharacterPulseState} state
 * @param {{traits?: unknown, profile?: unknown, initialAffect?: unknown}} bootstrapPayload
 * @param {{now?: number, source?: string}} [options]
 * @returns {CharacterPulseState}
 */
export function applyCharacterBootstrapState(state, bootstrapPayload, options = {}) {
  const payload = isPlainObject(bootstrapPayload) ? bootstrapPayload : {};
  const profile = isPlainObject(payload.profile) ? payload.profile : {};
  const initialAffect = isPlainObject(payload.initialAffect) ? payload.initialAffect : {};
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const opening = { ...state.affect };
  for (const key of ['intimacy', 'trust', 'valence']) {
    const min = key === 'valence' ? -100 : 0;
    opening[key] = clamp(initialAffect[key], min, 100, opening[key]);
  }
  const affect = normalizeAffect(opening);
  const nextState = {
    ...state,
    affect,
    traits: normalizeTraits({ ...state.traits, ...payload.traits }),
    profile: normalizeProfile({
      ...state.profile, ...profile,
      sleepSchedule: { ...state.profile.sleepSchedule, ...profile.sleepSchedule },
      baselines: { ...state.profile.baselines, ...profile.baselines },
    }),
    relationshipStage: deriveRelationshipStage(affect.intimacy),
    meta: { ...state.meta, updatedAt: now, bootstrappedAt: now, bootstrapSource: asText(options.source) || 'local' },
  };
  affect.inhibition = computeInhibition(nextState, now).inhibition;
  return nextState;
}
