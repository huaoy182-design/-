/**
 * @fileoverview HumanPulse（心脉）单一真相数据模型、12 维情绪契约、枚举与全防御归一化器。
 *
 * 架构红线：
 * - 纯原生 ES6 Module，零浏览器宿主与外部平台耦合、零第三方依赖。
 * - 所有数值均以直观的「点数制」（0~100 或 -100~+100，保留 1 位小数精度）存储与计算，
 *   确保每 1 点的增减在状态、UI 仪表盘与具身表达导演指令中精确一致。
 */

export const PULSE_SCHEMA_VERSION = 1;

/**
 * 12 维核心情绪与关系张力参数元数据表。
 * @readonly
 */
export const AFFECT_SPECS = Object.freeze({
  valence: Object.freeze({
    key: 'valence',
    label: '愉悦度',
    en: 'Valence',
    min: -100,
    max: 100,
    defaultVal: 0,
    color: '#fbbf24',
    icon: '☀️',
    desc: '情绪冷暖底色（-100 极寒绝望 ~ 0 平和 ~ +100 雀跃欣喜）',
  }),
  arousal: Object.freeze({
    key: 'arousal',
    label: '上头/唤醒',
    en: 'Arousal',
    min: 0,
    max: 100,
    defaultVal: 28,
    color: '#fb7185',
    icon: '⚡',
    desc: '神经激活强度（0 平静如水 ~ 100 呼吸急促心跳失控）',
  }),
  energy: Object.freeze({
    key: 'energy',
    label: '精力电量',
    en: 'Energy',
    min: 0,
    max: 100,
    defaultVal: 78,
    color: '#38bdf8',
    icon: '🔋',
    desc: '心理与生理电量（<=14 极度疲惫迷糊卸防 ~ 100 精神充沛）',
  }),
  longing: Object.freeze({
    key: 'longing',
    label: '思念值',
    en: 'Longing',
    min: 0,
    max: 100,
    defaultVal: 5,
    color: '#a78bfa',
    icon: '💜',
    desc: '随分离时长与依恋累积，重逢时爆发粘人、紧盯或幽怨试探',
  }),
  intimacy: Object.freeze({
    key: 'intimacy',
    label: '亲密度',
    en: 'Intimacy',
    min: 0,
    max: 100,
    defaultVal: 12,
    color: '#f472b6',
    icon: '💞',
    desc: '长期积累的关系深度，决定允许靠近的距离及思念/醋意乘数',
  }),
  trust: Object.freeze({
    key: 'trust',
    label: '安全感/信任',
    en: 'Trust',
    min: 0,
    max: 100,
    defaultVal: 50,
    color: '#34d399',
    icon: '🛡️',
    desc: '建难毁易的信任根基（<=14 刺猬多疑试探 ~ >=85 全心托付）',
  }),
  jealousy: Object.freeze({
    key: 'jealousy',
    label: '醋意/占有',
    en: 'Jealousy',
    min: 0,
    max: 100,
    defaultVal: 0,
    color: '#f59e0b',
    icon: '🍋',
    desc: '排他威胁触发的酸涩与占有欲（阴阳怪气 → 强势圈地追问）',
  }),
  anger: Object.freeze({
    key: 'anger',
    label: '怒气/烦躁',
    en: 'Anger',
    min: 0,
    max: 100,
    defaultVal: 0,
    color: '#ef4444',
    icon: '🔥',
    desc: '向外爆发的攻击性与火气（措辞带刺 → 撕破客套激烈质问）',
  }),
  grievance: Object.freeze({
    key: 'grievance',
    label: '委屈/积怨',
    en: 'Grievance',
    min: 0,
    max: 100,
    defaultVal: 0,
    color: '#60a5fa',
    icon: '💧',
    desc: '向内淤积的心酸与委屈（必须真诚哄劝才消，高值鼻酸哽咽决堤）',
  }),
  shame: Object.freeze({
    key: 'shame',
    label: '羞耻/害羞',
    en: 'Shame',
    min: 0,
    max: 100,
    defaultVal: 5,
    color: '#f9a8d4',
    icon: '🌸',
    desc: '撩拨或被戳穿心思时的羞怯窘迫（耳尖发烫 → 严重结巴当机）',
  }),
  vulnerability: Object.freeze({
    key: 'vulnerability',
    label: '脆弱/心软',
    en: 'Vulnerability',
    min: 0,
    max: 100,
    defaultVal: 15,
    color: '#c084fc',
    icon: '🌙',
    desc: '护甲软化与依赖倾向（深夜或受挫被接住时升高，易吐露心声）',
  }),
  inhibition: Object.freeze({
    key: 'inhibition',
    label: '理智防线',
    en: 'Inhibition',
    min: 5,
    max: 98,
    defaultVal: 68,
    color: '#818cf8',
    icon: '🔒',
    desc: '表达抑制门控（越高越克制隐忍，越低越容易失控破防直白流露）',
  }),
});

export const AFFECT_KEYS = Object.freeze(
  /** @type {Array<keyof typeof AFFECT_SPECS>} */ (Object.keys(AFFECT_SPECS)),
);

/**
 * 7 维角色性格基底坐标轴（0~100，默认 50）。
 * @readonly
 */
export const TRAIT_SPECS = Object.freeze({
  warmth: Object.freeze({ key: 'warmth', label: '温暖热情度', low: '高冷慢热', high: '热情主动', defaultVal: 50 }),
  reactivity: Object.freeze({ key: 'reactivity', label: '敏感易怒度', low: '钝感沉稳', high: '一点就着', defaultVal: 50 }),
  dominance: Object.freeze({ key: 'dominance', label: '主导占有欲', low: '顺从温顺', high: '强势占有', defaultVal: 50 }),
  guard: Object.freeze({ key: 'guard', label: '防备边界感', low: '毫无防备', high: '高墙深锁', defaultVal: 50 }),
  empathy: Object.freeze({ key: 'empathy', label: '共情心软度', low: '铁石心肠', high: '一哄就软', defaultVal: 50 }),
  expressiveness: Object.freeze({ key: 'expressiveness', label: '直率外露度', low: '嘴硬傲娇', high: '直球坦诚', defaultVal: 50 }),
  attachment: Object.freeze({ key: 'attachment', label: '依恋粘人度', low: '独立疏离', high: '极度依恋怕冷落', defaultVal: 50 }),
});

export const TRAIT_KEYS = Object.freeze(
  /** @type {Array<keyof typeof TRAIT_SPECS>} */ (Object.keys(TRAIT_SPECS)),
);

/**
 * 关系阶段枚举（按 intimacy 0~100 映射）。
 * @readonly
 */
export const RELATIONSHIP_STAGES = Object.freeze({
  STRANGER: 'stranger',       // < 25
  ACQUAINTANCE: 'acquaintance', // 25 ~ 54.9
  AMBIGUOUS: 'ambiguous',     // 55 ~ 79.9
  INTIMATE: 'intimate',       // >= 80
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
let idCounter = 0;

/**
 * 判断普通对象。
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
export function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * 安全数值裁剪（防 NaN / Infinity / 布尔值 / 空串 / -0）。
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} [fallback=min]
 * @returns {number}
 */
export function clamp(value, min, max, fallback = min) {
  const lo = Number.isFinite(min) ? min : 0;
  const hi = Number.isFinite(max) ? max : 100;
  const lower = Math.min(lo, hi);
  const upper = Math.max(lo, hi);
  const safeFb = Number.isFinite(fallback) ? Math.min(Math.max(fallback, lower), upper) : lower;

  let num = NaN;
  if (typeof value === 'number') {
    num = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 0) num = Number(trimmed);
  }
  if (num === Infinity) return upper;
  if (num === -Infinity) return lower;
  if (!Number.isFinite(num)) return Object.is(safeFb, -0) ? 0 : safeFb;

  const clamped = Math.min(Math.max(num, lower), upper);
  return Object.is(clamped, -0) ? 0 : clamped;
}

/**
 * 保留 1 位小数精度（消除浮点尾数噪声，同时保留每 0.1~1 点微调灵敏度）。
 * @param {number} n
 * @returns {number}
 */
export function round1(n) {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * 生成唯一 ID。
 * @param {string} [prefix='hp']
 * @returns {string}
 */
export function createId(prefix = 'hp') {
  const safe = typeof prefix === 'string' && prefix.trim() ? prefix.trim().replace(/[^a-zA-Z0-9_-]/g, '') : 'hp';
  idCounter = (idCounter + 1) % 1000000;
  return `${safe || 'hp'}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.floor(Math.random() * 46656).toString(36)}`;
}

/**
 * 标准化角色唯一定位键（优先去除空白并小写化）。
 * @param {unknown} rawNameOrId
 * @returns {string}
 */
export function normalizeCharacterKey(rawNameOrId) {
  if (typeof rawNameOrId !== 'string') return 'default_character';
  const cleaned = rawNameOrId.trim();
  return cleaned.length > 0 ? cleaned : 'default_character';
}

/**
 * 去重清理字符串数组。
 * @param {unknown} raw
 * @param {number} [maxLen=20]
 * @returns {string[]}
 */
export function normalizeStringArray(raw, maxLen = 20) {
  if (!Array.isArray(raw)) return [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const t = item.trim();
    if (!t) continue;
    const lower = t.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(t);
    if (out.length >= maxLen) break;
  }
  return out;
}

/**
 * 根据亲密度（0~100）推导关系阶段。
 * @param {number} intimacy
 * @returns {'stranger' | 'acquaintance' | 'ambiguous' | 'intimate'}
 */
export function deriveRelationshipStage(intimacy) {
  const val = clamp(intimacy, 0, 100, 0);
  if (val >= 80) return RELATIONSHIP_STAGES.INTIMATE;
  if (val >= 55) return RELATIONSHIP_STAGES.AMBIGUOUS;
  if (val >= 25) return RELATIONSHIP_STAGES.ACQUAINTANCE;
  return RELATIONSHIP_STAGES.STRANGER;
}

/**
 * 归一化 12 维情绪对象（含可选手动抑制锁定 `inhibitionOverride`）。
 * @param {unknown} raw
 * @returns {Record<string, any>}
 */
export function normalizeAffect(raw) {
  const src = isPlainObject(raw) ? raw : {};
  /** @type {Record<string, any>} */
  const affect = {};
  for (const key of AFFECT_KEYS) {
    const spec = AFFECT_SPECS[key];
    affect[key] = round1(clamp(src[key], spec.min, spec.max, spec.defaultVal));
  }
  affect.inhibitionOverride =
    src.inhibitionOverride !== null &&
    src.inhibitionOverride !== undefined &&
    src.inhibitionOverride !== '' &&
    Number.isFinite(Number(src.inhibitionOverride))
      ? round1(clamp(src.inhibitionOverride, 5, 98, 68))
      : null;
  return affect;
}

/**
 * 归一化 7 维性格基底。
 * @param {unknown} raw
 * @returns {Record<string, number>}
 */
export function normalizeTraits(raw) {
  const src = isPlainObject(raw) ? raw : {};
  /** @type {Record<string, number>} */
  const traits = {};
  for (const key of TRAIT_KEYS) {
    const spec = TRAIT_SPECS[key];
    traits[key] = round1(clamp(src[key], 0, 100, spec.defaultVal));
  }
  return traits;
}

/**
 * 归一化角色人设锚点、昼夜作息与情绪稳态基准线。
 * @param {unknown} raw
 */
export function normalizeProfile(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawSleep = isPlainObject(src.sleepSchedule) ? src.sleepSchedule : {};
  const rawBase = isPlainObject(src.baselines) ? src.baselines : {};

  return {
    speechStyle: typeof src.speechStyle === 'string' ? src.speechStyle.trim().slice(0, 160) : '',
    coreValues: normalizeStringArray(src.coreValues, 10),
    landmines: normalizeStringArray(src.landmines, 16),
    soothers: normalizeStringArray(src.soothers, 16),
    sleepSchedule: {
      lateNightStartHour: Math.round(clamp(rawSleep.lateNightStartHour, 0, 23, 23)),
      lateNightEndHour: Math.round(clamp(rawSleep.lateNightEndHour, 0, 23, 5)),
    },
    baselines: {
      valence: round1(clamp(rawBase.valence, -60, 60, 0)),
      arousal: round1(clamp(rawBase.arousal, 5, 70, 28)),
      energy: round1(clamp(rawBase.energy, 30, 100, 78)),
      trust: round1(clamp(rawBase.trust, 10, 95, 50)),
      vulnerability: round1(clamp(rawBase.vulnerability, 5, 65, 15)),
    },
  };
}

/**
 * 归一化手动锁定配置（支持整角色纯手动锁定，或单独锁定任意几个情绪维度不被 AI/时间改写）。
 * @param {unknown} raw
 */
export function normalizeManualLocks(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawKeys = Array.isArray(src.lockedAffectKeys) ? src.lockedAffectKeys : [];
  const validSet = new Set(AFFECT_KEYS);
  /** @type {string[]} */
  const lockedAffectKeys = [];
  const seen = new Set();
  for (const item of rawKeys) {
    if (typeof item !== 'string') continue;
    const k = item.trim();
    if (!validSet.has(k) || seen.has(k)) continue;
    seen.add(k);
    lockedAffectKeys.push(k);
  }
  return {
    characterLocked: src.characterLocked === true,
    lockedAffectKeys,
  };
}

/**
 * 归一化单条情绪脉搏变动日志。
 * @param {unknown} raw
 * @param {number} fallbackNow
 */
export function normalizeHistoryEntry(raw, fallbackNow) {
  const src = isPlainObject(raw) ? raw : {};
  const rawDeltas = isPlainObject(src.appliedDeltas) ? src.appliedDeltas : {};
  /** @type {Record<string, number>} */
  const appliedDeltas = {};
  for (const k of AFFECT_KEYS) {
    if (rawDeltas[k] !== undefined && Number.isFinite(Number(rawDeltas[k]))) {
      const d = round1(clamp(rawDeltas[k], -100, 100, 0));
      if (d !== 0) appliedDeltas[k] = d;
    }
  }
  const validSources = new Set(['ai', 'local', 'time', 'manual', 'bootstrap']);
  const source = typeof src.source === 'string' && validSources.has(src.source) ? src.source : 'ai';

  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createId('log'),
    timestamp:
      typeof src.timestamp === 'number' && Number.isFinite(src.timestamp) && src.timestamp > 0
        ? Math.floor(src.timestamp)
        : fallbackNow,
    source,
    reason: typeof src.reason === 'string' ? src.reason.trim().slice(0, 200) : '',
    appliedDeltas,
    dominantEmotion: typeof src.dominantEmotion === 'string' ? src.dominantEmotion.trim() : 'valence',
  };
}

/**
 * 归一化单个角色的完整情绪状态档案（纯函数，不修改入参）。
 * @param {unknown} raw
 * @param {{ now?: number, characterKey?: string, characterName?: string, characterId?: string }} [options={}]
 */
export function normalizeCharacterState(raw, options = {}) {
  const now =
    typeof options?.now === 'number' && Number.isFinite(options.now) && options.now > 0
      ? Math.floor(options.now)
      : Date.now();
  const src = isPlainObject(raw) ? raw : {};

  const characterName =
    (typeof src.characterName === 'string' && src.characterName.trim()) ||
    (typeof options?.characterName === 'string' && options.characterName.trim()) ||
    (typeof src.characterKey === 'string' && src.characterKey.trim()) ||
    (typeof options?.characterKey === 'string' && options.characterKey.trim()) ||
    '未命名角色';

  const characterId =
    (typeof src.characterId === 'string' && src.characterId.trim()) ||
    (typeof options?.characterId === 'string' && options.characterId.trim()) ||
    characterName;

  const characterKey = normalizeCharacterKey(
    src.characterKey || options?.characterKey || characterId || characterName,
  );

  const affect = normalizeAffect(src.affect);
  const traits = normalizeTraits(src.traits);
  const profile = normalizeProfile(src.profile);
  const manualLocks = normalizeManualLocks(src.manualLocks);

  const rawHistory = Array.isArray(src.history) ? src.history : [];
  const history = rawHistory
    .filter((item) => isPlainObject(item))
    .slice(-30)
    .map((item) => normalizeHistoryEntry(item, now));

  const rawMeta = isPlainObject(src.meta) ? src.meta : {};
  const createdAt =
    typeof rawMeta.createdAt === 'number' && Number.isFinite(rawMeta.createdAt) && rawMeta.createdAt > 0
      ? Math.floor(rawMeta.createdAt)
      : now;
  const updatedAt =
    typeof rawMeta.updatedAt === 'number' && Number.isFinite(rawMeta.updatedAt) && rawMeta.updatedAt >= createdAt
      ? Math.floor(rawMeta.updatedAt)
      : Math.max(createdAt, now);
  const lastInteractionAt =
    typeof rawMeta.lastInteractionAt === 'number' &&
    Number.isFinite(rawMeta.lastInteractionAt) &&
    rawMeta.lastInteractionAt > 0
      ? Math.floor(rawMeta.lastInteractionAt)
      : updatedAt;
  const bootstrappedAt =
    typeof rawMeta.bootstrappedAt === 'number' &&
    Number.isFinite(rawMeta.bootstrappedAt) &&
    rawMeta.bootstrappedAt > 0
      ? Math.floor(rawMeta.bootstrappedAt)
      : null;

  return {
    schemaVersion: PULSE_SCHEMA_VERSION,
    characterKey,
    characterId,
    characterName,
    relationshipStage: deriveRelationshipStage(affect.intimacy),
    affect,
    traits,
    profile,
    manualLocks,
    history,
    meta: {
      createdAt,
      updatedAt,
      lastInteractionAt,
      bootstrappedAt,
      bootstrapSource: typeof rawMeta.bootstrapSource === 'string' ? rawMeta.bootstrapSource.trim() : '',
      turnCount: Math.max(0, Math.floor(clamp(rawMeta.turnCount, 0, 1000000, 0))),
      reunionPending: rawMeta.reunionPending === true,
      lastSeparationHours: round1(clamp(rawMeta.lastSeparationHours, 0, 100000, 0)),
    },
  };
}

/**
 * 创建新角色默认情绪档案。
 * @param {{ now?: number, characterKey?: string, characterName?: string, characterId?: string }} [options={}]
 */
export function createDefaultCharacterState(options = {}) {
  return normalizeCharacterState({}, options);
}

/**
 * 归一化全局设置与单主力 API 配置。
 * @param {unknown} raw
 */
export function normalizeSettings(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawApi = isPlainObject(src.api) ? src.api : {};
  const rawHeaders = isPlainObject(rawApi.extraHeaders) ? rawApi.extraHeaders : {};
  /** @type {Record<string, string>} */
  const extraHeaders = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    const ck = k.trim();
    if (!ck || FORBIDDEN_KEYS.has(ck) || /[\r\n]/.test(ck)) continue;
    const cv = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
    if (!cv || /[\r\n]/.test(cv)) continue;
    extraHeaders[ck] = cv;
  }

  return {
    schemaVersion: PULSE_SCHEMA_VERSION,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    showFloatingHud: typeof src.showFloatingHud === 'boolean' ? src.showFloatingHud : true,
    autoTuneOnMessage: typeof src.autoTuneOnMessage === 'boolean' ? src.autoTuneOnMessage : true,
    autoBootstrapFromWorldInfo:
      typeof src.autoBootstrapFromWorldInfo === 'boolean' ? src.autoBootstrapFromWorldInfo : true,
    yieldToHumanPulseFlag: true,
    sensitivity: round1(clamp(src.sensitivity, 0.5, 1.6, 1.0)),
    maxPromptChars: Math.round(clamp(src.maxPromptChars, 300, 4000, 1150)),
    enableTimeOverride: src.enableTimeOverride === true,
    simulatedTimeMs:
      typeof src.simulatedTimeMs === 'number' && Number.isFinite(src.simulatedTimeMs) && src.simulatedTimeMs > 0
        ? Math.floor(src.simulatedTimeMs)
        : null,
    api: {
      name:
        typeof rawApi.name === 'string' && rawApi.name.trim()
          ? rawApi.name.trim()
          : '主力情绪推理 API',
      baseUrl:
        typeof rawApi.baseUrl === 'string'
          ? rawApi.baseUrl.trim().replace(/\/+$/, '')
          : 'https://api.openai.com/v1',
      apiKey: typeof rawApi.apiKey === 'string' ? rawApi.apiKey.trim() : '',
      model: typeof rawApi.model === 'string' ? rawApi.model.trim() : '',
      timeoutMs: Math.round(clamp(rawApi.timeoutMs, 1500, 120000, 18000)),
      extraHeaders,
    },
  };
}

/**
 * 创建默认全局配置。
 * @param {Record<string, any>} [overrides={}]
 */
export function createDefaultSettings(overrides = {}) {
  return normalizeSettings(overrides);
}
