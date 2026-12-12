/**
 * @fileoverview PsycheAtlas（心象图谱）五层现代实证心理学人格 + LOTS 四源交叉验证单一真相数据契约。
 *
 * 三类字段严格分治原则：
 * - [A] 严格连续数值变量：用于先天神经阈值（rRST+Rothbart）、跨情境特质基线（HEXACO 6域+24分面）、
 *       实时需求与情绪状态（SDT 独立满足/受挫、依恋、IPC、Schwartz 两轴、Valence/Arousal/Energy/Tension）、
 *       场景阻力/支持与 LOTS 自他偏差 D = S - O。
 * - [B] 半结构化混合对象：CAPS If-Then 规则（含迟滞阈值与冷却）、Beck/Young 18 类图式（原句+激活度）、
 *       McClelland 内隐动机、Gross 五阶段、Vaillant 四级离散防御、5P 因果条目。
 * - [C] 严格定性文字叙事锚点：McAdams 核场景正文与自传推理、刺激意义、生态规则、多源证据原话。
 *
 * 架构红线：纯原生 ES6 Module，零外部宿主耦合、零第三方依赖。
 */

export const ATLAS_SCHEMA_VERSION = 1;

/** 长期情感与关系底色核心维度元数据（角色卡有则时刻同步，没有则插件自主慢速演化） */
export const LONG_TERM_AFFECT_SPECS = Object.freeze({
  affection: Object.freeze({ key: 'affection', label: '好感度', min: 0, max: 100, defaultVal: 20, color: '#f472b6' }),
  trust: Object.freeze({ key: 'trust', label: '信任度', min: 0, max: 100, defaultVal: 25, color: '#38bdf8' }),
  desire: Object.freeze({ key: 'desire', label: '欲望度', min: 0, max: 100, defaultVal: 10, color: '#fb7185' }),
  submission: Object.freeze({ key: 'submission', label: '被掌控度', min: 0, max: 100, defaultVal: 15, color: '#c084fc' }),
  dependence: Object.freeze({ key: 'dependence', label: '依赖度', min: 0, max: 100, defaultVal: 20, color: '#fbbf24' }),
});
export const LONG_TERM_AFFECT_KEYS = Object.freeze(Object.keys(LONG_TERM_AFFECT_SPECS));

/** 第 1 层：rRST + Rothbart 生物与气质连续维度元数据 */
export const TEMPERAMENT_SPECS = Object.freeze({
  bas: Object.freeze({ key: 'bas', label: 'BAS 奖赏趋近', min: 0, max: 100, defaultVal: 50, low: '奖赏钝感/低动力', high: '高奖赏驱动/冲动趋近', color: '#fbbf24' }),
  fffs: Object.freeze({ key: 'fffs', label: 'FFFS 威胁回避', min: 0, max: 100, defaultVal: 50, low: '低威胁戒备', high: '强战逃僵直/即时防卫', color: '#f43f5e' }),
  bis: Object.freeze({ key: 'bis', label: 'BIS 冲突警觉', min: 0, max: 100, defaultVal: 50, low: '少犹豫反刍', high: '高目标冲突焦虑/反复权衡', color: '#a78bfa' }),
  surgency: Object.freeze({ key: 'surgency', label: '积极情绪活跃', min: 0, max: 100, defaultVal: 50, low: '低唤起安静', high: '高活跃易兴奋', color: '#34d399' }),
  negativeAffectivity: Object.freeze({ key: 'negativeAffectivity', label: '负性情感反应', min: 0, max: 100, defaultVal: 50, low: '负向反应平缓', high: '负向刺激敏感波动大', color: '#fb7185' }),
  effortfulControl: Object.freeze({ key: 'effortfulControl', label: '努力控制(刹车)', min: 0, max: 100, defaultVal: 50, low: '冲动难自控', high: '强注意转移与冲动抑制', color: '#38bdf8' }),
});
export const TEMPERAMENT_KEYS = Object.freeze(Object.keys(TEMPERAMENT_SPECS));

/** 第 2 层：HEXACO 六因素与 24 细分侧面元数据 */
export const HEXACO_SPECS = Object.freeze({
  honestyHumility: Object.freeze({
    key: 'honestyHumility',
    label: 'H 诚实-谦逊',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '精于算计/追逐特权',
    high: '真诚公平/谦逊避贪',
    color: '#34d399',
    facets: [
      { key: 'sincerity', label: '真诚度' },
      { key: 'fairness', label: '公平感' },
      { key: 'greedAvoidance', label: '避贪婪' },
      { key: 'modesty', label: '谦逊度' },
    ],
  }),
  emotionality: Object.freeze({
    key: 'emotionality',
    label: 'E 情绪性',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '情感疏离/少畏惧',
    high: '易焦虑感伤/重情感依赖',
    color: '#f472b6',
    facets: [
      { key: 'fearfulness', label: '畏惧感' },
      { key: 'anxiety', label: '焦虑倾向' },
      { key: 'dependence', label: '情感依赖' },
      { key: 'sentimentality', label: '共情感伤' },
    ],
  }),
  extraversion: Object.freeze({
    key: 'extraversion',
    label: 'X 外向性',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '内敛独处/低社交自信',
    high: '社交自信/合群有活力',
    color: '#fbbf24',
    facets: [
      { key: 'socialSelfEsteem', label: '社交自尊' },
      { key: 'socialBoldness', label: '社交胆量' },
      { key: 'sociability', label: '合群倾向' },
      { key: 'liveliness', label: '日常活力' },
    ],
  }),
  agreeableness: Object.freeze({
    key: 'agreeableness',
    label: 'A 宜人性(抗怒)',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '易记仇固执/暴躁挑剔',
    high: '宽容温和/灵活有耐心',
    color: '#60a5fa',
    facets: [
      { key: 'forgiveness', label: '宽恕度' },
      { key: 'gentleness', label: '温和度' },
      { key: 'flexibility', label: '灵活妥协' },
      { key: 'patience', label: '耐心抗怒' },
    ],
  }),
  conscientiousness: Object.freeze({
    key: 'conscientiousness',
    label: 'C 尽责性',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '随性拖延/冲动行事',
    high: '条理勤勉/审慎完美',
    color: '#818cf8',
    facets: [
      { key: 'organization', label: '条理性' },
      { key: 'diligence', label: '勤勉度' },
      { key: 'perfectionism', label: '完美主义' },
      { key: 'prudence', label: '审慎克制' },
    ],
  }),
  openness: Object.freeze({
    key: 'openness',
    label: 'O 经验开放性',
    min: 0,
    max: 100,
    defaultVal: 50,
    low: '务实传统/排斥异端',
    high: '求知审美/创造非传统',
    color: '#c084fc',
    facets: [
      { key: 'aestheticAppreciation', label: '审美敏感' },
      { key: 'inquisitiveness', label: '求知探索' },
      { key: 'creativity', label: '创造想象' },
      { key: 'unconventionality', label: '非传统性' },
    ],
  }),
});
export const HEXACO_KEYS = Object.freeze(Object.keys(HEXACO_SPECS));
export const HEXACO_FACET_KEYS = Object.freeze(
  HEXACO_KEYS.flatMap((k) => HEXACO_SPECS[k].facets.map((f) => f.key)),
);

/** 第 3 层：实时瞬时情绪与 SDT 独立满足/受挫状态元数据 */
export const LIVE_STATE_SPECS = Object.freeze({
  valence: Object.freeze({ key: 'valence', label: '效价 Valence', icon: '☀️', min: -100, max: 100, defaultVal: 0, color: '#fbbf24' }),
  arousal: Object.freeze({ key: 'arousal', label: '唤醒 Arousal', icon: '⚡', min: 0, max: 100, defaultVal: 28, color: '#fb923c' }),
  energy: Object.freeze({ key: 'energy', label: '精力 Energy', icon: '🔋', min: 0, max: 100, defaultVal: 78, color: '#34d399' }),
  tension: Object.freeze({ key: 'tension', label: '内在张力 Tension', icon: '🌀', min: 0, max: 100, defaultVal: 18, color: '#f43f5e' }),
});
export const LIVE_STATE_KEYS = Object.freeze(Object.keys(LIVE_STATE_SPECS));

export const SDT_SPECS = Object.freeze({
  autonomySat: Object.freeze({ key: 'autonomySat', label: '自主·满足', min: 5, max: 95, defaultVal: 55, color: '#34d399' }),
  autonomyFrust: Object.freeze({ key: 'autonomyFrust', label: '自主·受挫', min: 5, max: 95, defaultVal: 15, color: '#f43f5e' }),
  competenceSat: Object.freeze({ key: 'competenceSat', label: '胜任·满足', min: 5, max: 95, defaultVal: 55, color: '#38bdf8' }),
  competenceFrust: Object.freeze({ key: 'competenceFrust', label: '胜任·受挫', min: 5, max: 95, defaultVal: 15, color: '#fb923c' }),
  relatednessSat: Object.freeze({ key: 'relatednessSat', label: '归属·满足', min: 5, max: 95, defaultVal: 50, color: '#c084fc' }),
  relatednessFrust: Object.freeze({ key: 'relatednessFrust', label: '归属·受挫', min: 5, max: 95, defaultVal: 15, color: '#f472b6' }),
});
export const SDT_KEYS = Object.freeze(Object.keys(SDT_SPECS));

/** Jeffrey Young 18 种早期适应不良图式枚举 */
export const YOUNG_SCHEMA_TYPES = Object.freeze([
  '抛弃/不稳定',
  '不信任/受虐待',
  '情感剥夺',
  '缺陷/羞耻',
  '社会孤立/疏离',
  '依赖/无能',
  '易受伤害/灾难感',
  '缠结/未发展自我',
  '失败图式',
  '特权/夸大',
  '自律不足',
  '屈从顺应',
  '自我牺牲',
  '寻求认可/赞许',
  '消极/悲观',
  '情感压抑',
  '严苛标准/过度挑剔',
  '惩罚倾向',
]);

/** Gross 五阶段情绪调节枚举 */
export const GROSS_STAGES = Object.freeze({
  situation_selection: '情境选择（主动避开或趋近特定场合）',
  situation_modification: '情境修正（直接改变话题或现场局势）',
  attentional_deployment: '注意分配（转移注意力或反复反刍）',
  cognitive_reappraisal: '认知重评（在情绪成型前重构事件意义）',
  response_suppression: '表达压抑（情绪已起但强压表情与语气）',
});
export const GROSS_STAGE_KEYS = Object.freeze(Object.keys(GROSS_STAGES));

/** Vaillant 四级离散防御机制层级 */
export const VAILLANT_LEVELS = Object.freeze({
  mature: '成熟级（升华、幽默、利他、预期、有意识抑制）',
  neurotic: '神经症级（理智化、压抑、反向形成、置换、解离）',
  immature: '不成熟级（投射、被动攻击、见诸行动、白日梦幻想）',
  psychotic: '病理级（妄想性否认、严重扭曲现实）',
});
export const VAILLANT_LEVEL_KEYS = Object.freeze(Object.keys(VAILLANT_LEVELS));

/** McAdams 叙事序列基调与主题重心 */
export const NARRATIVE_TONES = Object.freeze({
  redemption: '救赎序列（苦难最终催生成长与价值）',
  contamination: '污染序列（美好事物终被破坏与玷污）',
  mixed: '混合序列（救赎与污染交织）',
  unencoded: '尚未编码',
});

export const NARRATIVE_THEMES = Object.freeze({
  agency: '能动性重心（掌控、成就、独立自主）',
  communion: '联结性重心（爱、归属、对话共情）',
  dual: '能动与联结并重',
  unencoded: '尚未编码',
});

/** 第 5 层微系统：社会关系网络类型枚举 */
export const SOCIAL_RELATION_TYPES = Object.freeze({
  family: '家人/亲属',
  romantic: '恋人/暧昧',
  friend: '朋友/闺蜜',
  mentor: '师徒/前辈',
  rival: '对手/情敌',
  authority: '权威/上下级',
  ally: '同伴/盟友',
  other: '其他关系',
});
export const SOCIAL_RELATION_TYPE_KEYS = Object.freeze(Object.keys(SOCIAL_RELATION_TYPES));

/** LOTS 四类数据源 */
export const LOTS_SOURCES = Object.freeze({
  L: 'L-data（客观生活记录/行为轨迹）',
  O: 'O-data（他人观察视角/外部评价）',
  T: 'T-data（受控情境/压力下实测反应）',
  S: 'S-data（角色口头自述/主观自我理解）',
});

/** 事件线索白名单 */
export const EVENT_CUE_TYPES = Object.freeze([
  'reward',
  'direct_threat',
  'goal_conflict',
  'rejection',
  'intrusion',
  'autonomy_support',
  'autonomy_thwart',
  'competence_support',
  'competence_thwart',
  'relatedness_support',
  'relatedness_thwart',
  'moral_temptation',
  'public_criticism',
  'sincere_repair',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} v @returns {v is Record<string, any>} */
export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {unknown} value @param {number} min @param {number} max @param {number} [fallback=min] */
export function clamp(value, min, max, fallback = min) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** @param {number} n */
export function round1(n) {
  return Math.round(n * 10) / 10;
}

/** @param {string} [prefix='pa'] */
export function createId(prefix = 'pa') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** @param {unknown} rawKey */
export function normalizeCharacterKey(rawKey) {
  if (typeof rawKey === 'string' && rawKey.trim().length > 0) {
    return rawKey.trim().slice(0, 120);
  }
  return 'default_character';
}

/** @param {unknown} list @param {number} [maxItems=16] @returns {string[]} */
export function normalizeStringArray(list, maxItems = 16) {
  if (!Array.isArray(list)) return [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, 140);
    if (!cleaned) continue;
    const low = cleaned.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** @param {unknown} raw */
export function normalizeTemperament(raw) {
  const src = isPlainObject(raw) ? raw : {};
  /** @type {Record<string, any>} */
  const out = {};
  for (const k of TEMPERAMENT_KEYS) {
    const sp = TEMPERAMENT_SPECS[k];
    out[k] = round1(clamp(src[k], sp.min, sp.max, sp.defaultVal));
  }
  out.stimulusNotes = typeof src.stimulusNotes === 'string' ? src.stimulusNotes.trim().slice(0, 320) : '';
  return out;
}

/** @param {unknown} raw */
export function normalizeTraits(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawHex = isPlainObject(src.hexaco) ? src.hexaco : src;
  /** @type {Record<string, number>} */
  const hexaco = {};
  for (const k of HEXACO_KEYS) {
    const sp = HEXACO_SPECS[k];
    hexaco[k] = round1(clamp(rawHex[k], sp.min, sp.max, sp.defaultVal));
  }

  const rawFacets = isPlainObject(src.facets) ? src.facets : {};
  /** @type {Record<string, number | null>} */
  const facets = {};
  for (const fk of HEXACO_FACET_KEYS) {
    const v = rawFacets[fk];
    facets[fk] = v === null || v === undefined || v === '' ? null : round1(clamp(v, 0, 100, 50));
  }

  return {
    hexaco,
    facets,
    traitExpressionNotes:
      typeof src.traitExpressionNotes === 'string' ? src.traitExpressionNotes.trim().slice(0, 320) : '',
  };
}

/** @param {unknown} raw */
export function normalizeCapsRule(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawW = Number(src.weight);
  const scaledWeight = Number.isFinite(rawW) && rawW > 0 && rawW <= 1 ? rawW * 100 : src.weight;
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createId('caps'),
    ifCueText: typeof src.ifCueText === 'string' ? src.ifCueText.trim().slice(0, 160) : '',
    cueTags: normalizeStringArray(src.cueTags, 8),
    thenBehaviorText: typeof src.thenBehaviorText === 'string' ? src.thenBehaviorText.trim().slice(0, 180) : '',
    weight: round1(clamp(scaledWeight, 0, 100, 60)),
    threshold: round1(clamp(src.threshold, 10, 95, 60)),
    cooldownTurns: Math.round(clamp(src.cooldownTurns, 0, 10, 2)),
    lastTriggeredTurn: Math.round(clamp(src.lastTriggeredTurn, -100, 1000000, -10)),
    active: src.active === true,
  };
}

/** @param {unknown} raw */
export function normalizeSchemaItem(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawType = typeof src.schemaType === 'string' ? src.schemaType.trim() : '';
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createId('sch'),
    schemaType: rawType || YOUNG_SCHEMA_TYPES[0],
    coreBeliefText: typeof src.coreBeliefText === 'string' ? src.coreBeliefText.trim().slice(0, 180) : '',
    cueTags: normalizeStringArray(src.cueTags, 8),
    activation: round1(clamp(src.activation, 0, 100, 15)),
  };
}

/** @param {unknown} raw */
export function normalizeAdaptations(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawState = isPlainObject(src.state) ? src.state : {};
  const rawSdt = isPlainObject(rawState.sdt) ? rawState.sdt : {};
  const rawAtt = isPlainObject(src.attachment) ? src.attachment : {};
  const rawIpc = isPlainObject(src.ipc) ? src.ipc : {};
  const rawSch = isPlainObject(src.schwartz) ? src.schwartz : {};
  const rawMot = isPlainObject(src.implicitMotives) ? src.implicitMotives : {};
  const rawGross = isPlainObject(src.grossRegulation) ? src.grossRegulation : {};
  const rawVail = isPlainObject(src.vaillantDefenses) ? src.vaillantDefenses : {};

  /** @type {Record<string, number>} */
  const sdt = {};
  for (const k of SDT_KEYS) {
    const sp = SDT_SPECS[k];
    sdt[k] = round1(clamp(rawSdt[k], sp.min, sp.max, sp.defaultVal));
  }

  const rawStageWeights = isPlainObject(rawGross.stageWeights) ? rawGross.stageWeights : {};
  /** @type {Record<string, number>} */
  const stageWeights = {};
  for (const sk of GROSS_STAGE_KEYS) {
    stageWeights[sk] = round1(clamp(rawStageWeights[sk], 0, 100, sk === 'cognitive_reappraisal' ? 55 : 45));
  }
  const preferredStage = GROSS_STAGE_KEYS.includes(rawGross.preferredStage)
    ? rawGross.preferredStage
    : 'cognitive_reappraisal';

  const primaryLevel = VAILLANT_LEVEL_KEYS.includes(rawVail.primaryLevel)
    ? rawVail.primaryLevel
    : 'neurotic';

  const capsRules = Array.isArray(src.capsRules)
    ? src.capsRules
        .filter((r) => isPlainObject(r))
        .slice(0, 12)
        .map(normalizeCapsRule)
        .filter((r) => r.ifCueText || r.thenBehaviorText)
    : [];

  const schemas = Array.isArray(src.schemas)
    ? src.schemas
        .filter((s) => isPlainObject(s))
        .slice(0, 10)
        .map(normalizeSchemaItem)
    : [];

  return {
    state: {
      valence: round1(clamp(rawState.valence, -100, 100, 0)),
      arousal: round1(clamp(rawState.arousal, 0, 100, 28)),
      energy: round1(clamp(rawState.energy, 0, 100, 78)),
      tension: round1(clamp(rawState.tension, 0, 100, 18)),
      sdt,
    },
    attachment: {
      anxiety: round1(clamp(rawAtt.anxiety, 0, 100, 40)),
      avoidance: round1(clamp(rawAtt.avoidance, 0, 100, 40)),
    },
    ipc: {
      agency: round1(clamp(rawIpc.agency, -100, 100, 0)),
      communion: round1(clamp(rawIpc.communion, -100, 100, 0)),
    },
    schwartz: {
      opennessVsConservation: round1(clamp(rawSch.opennessVsConservation, -100, 100, 0)),
      transcendenceVsEnhancement: round1(clamp(rawSch.transcendenceVsEnhancement, -100, 100, 0)),
      priorityValues: normalizeStringArray(rawSch.priorityValues, 6),
      conflictNote: typeof rawSch.conflictNote === 'string' ? rawSch.conflictNote.trim().slice(0, 220) : '',
    },
    implicitMotives: {
      nAch: round1(clamp(rawMot.nAch, 0, 100, 50)),
      nPow: round1(clamp(rawMot.nPow, 0, 100, 50)),
      nAff: round1(clamp(rawMot.nAff, 0, 100, 50)),
      explicitVsImplicitGap:
        typeof rawMot.explicitVsImplicitGap === 'string' ? rawMot.explicitVsImplicitGap.trim().slice(0, 220) : '',
    },
    capsRules,
    schemas,
    grossRegulation: {
      preferredStage,
      stageWeights,
      habitNote: typeof rawGross.habitNote === 'string' ? rawGross.habitNote.trim().slice(0, 200) : '',
    },
    vaillantDefenses: {
      primaryLevel,
      mechanisms: normalizeStringArray(rawVail.mechanisms, 8),
      triggerNote: typeof rawVail.triggerNote === 'string' ? rawVail.triggerNote.trim().slice(0, 200) : '',
    },
  };
}

/** @param {unknown} raw */
export function normalizeNarrative(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const validTypes = new Set(['high_point', 'low_point', 'turning_point']);
  const nuclearScenes = Array.isArray(src.nuclearScenes)
    ? src.nuclearScenes
        .filter((s) => isPlainObject(s))
        .slice(0, 10)
        .map((s) => ({
          id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : createId('scn'),
          type: validTypes.has(s.type) ? s.type : 'turning_point',
          title: typeof s.title === 'string' ? s.title.trim().slice(0, 80) : '关键记忆片段',
          narrativeText: typeof s.narrativeText === 'string' ? s.narrativeText.trim().slice(0, 320) : '',
          triggerKeywords: normalizeStringArray(s.triggerKeywords, 8),
        }))
        .filter((s) => s.title || s.narrativeText)
    : [];

  const sequenceTone =
    typeof src.sequenceTone === 'string' && Object.prototype.hasOwnProperty.call(NARRATIVE_TONES, src.sequenceTone)
      ? src.sequenceTone
      : 'unencoded';
  const themeFocus =
    typeof src.themeFocus === 'string' && Object.prototype.hasOwnProperty.call(NARRATIVE_THEMES, src.themeFocus)
      ? src.themeFocus
      : 'unencoded';

  return {
    nuclearScenes,
    sequenceTone,
    themeFocus,
    toneExplanation: typeof src.toneExplanation === 'string' ? src.toneExplanation.trim().slice(0, 220) : '',
    autobiographicalReasoning:
      typeof src.autobiographicalReasoning === 'string' ? src.autobiographicalReasoning.trim().slice(0, 300) : '',
  };
}

/** @param {unknown} raw */
export function normalizeSocialRelation(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const targetName = typeof src.targetName === 'string' ? src.targetName.trim().slice(0, 32) : '';
  if (!targetName) return null;
  const relType =
    typeof src.relationType === 'string' && SOCIAL_RELATION_TYPE_KEYS.includes(src.relationType)
      ? src.relationType
      : 'other';
  const validSources = new Set(['lore', 'chat', 'manual']);
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createId('rel'),
    targetName,
    relationType: relType,
    roleLabel: typeof src.roleLabel === 'string' ? src.roleLabel.trim().slice(0, 24) : '',
    closeness: round1(clamp(src.closeness, 0, 100, 50)),
    tension: round1(clamp(src.tension, 0, 100, 20)),
    powerBalance: round1(clamp(src.powerBalance, -100, 100, 0)),
    attitude: typeof src.attitude === 'string' ? src.attitude.trim().slice(0, 120) : '',
    source: validSources.has(src.source) ? src.source : 'lore',
    updatedAt:
      typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) && src.updatedAt > 0
        ? Math.floor(src.updatedAt)
        : 0,
  };
}

/** @param {unknown} raw */
export function normalizeSocialNetwork(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Map();
  for (const item of raw) {
    const norm = normalizeSocialRelation(item);
    if (!norm) continue;
    const key = norm.targetName.toLowerCase();
    seen.set(key, norm);
  }
  return Array.from(seen.values()).slice(-24);
}

/** @param {unknown} raw */
export function normalizeEcology5P(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawEco = isPlainObject(src.ecology) ? src.ecology : {};
  const raw5p = isPlainObject(src.fiveP) ? src.fiveP : {};

  return {
    sceneFriction: round1(clamp(src.sceneFriction, 0, 100, 20)),
    availableSupport: round1(clamp(src.availableSupport, 0, 100, 50)),
    ecology: {
      microsystem: typeof rawEco.microsystem === 'string' ? rawEco.microsystem.trim().slice(0, 320) : '',
      mesosystem: typeof rawEco.mesosystem === 'string' ? rawEco.mesosystem.trim().slice(0, 200) : '',
      exosystem: typeof rawEco.exosystem === 'string' ? rawEco.exosystem.trim().slice(0, 200) : '',
      macrosystem: typeof rawEco.macrosystem === 'string' ? rawEco.macrosystem.trim().slice(0, 200) : '',
      chronosystem: typeof rawEco.chronosystem === 'string' ? rawEco.chronosystem.trim().slice(0, 200) : '',
    },
    socialNetwork: normalizeSocialNetwork(src.socialNetwork),
    fiveP: {
      presenting: typeof raw5p.presenting === 'string' ? raw5p.presenting.trim().slice(0, 240) : '',
      predisposing: normalizeStringArray(raw5p.predisposing, 8),
      precipitating: normalizeStringArray(raw5p.precipitating, 8),
      perpetuating: normalizeStringArray(raw5p.perpetuating, 8),
      protective: normalizeStringArray(raw5p.protective, 8),
    },
  };
}

/** @param {unknown} raw @param {number} fallbackNow */
export function normalizeLots(raw, fallbackNow) {
  const src = isPlainObject(raw) ? raw : {};
  const validSources = new Set(['L', 'O', 'T', 'S']);
  const records = Array.isArray(src.records)
    ? src.records
        .filter((r) => isPlainObject(r))
        .slice(-40)
        .map((r) => ({
          id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : createId('lots'),
          source: validSources.has(r.source) ? r.source : 'O',
          reporter: typeof r.reporter === 'string' ? r.reporter.trim().slice(0, 60) : '旁观记录',
          construct: typeof r.construct === 'string' ? r.construct.trim().slice(0, 60) : '情绪表现',
          score: r.score === null || r.score === undefined || r.score === '' ? null : round1(clamp(r.score, 0, 100, 50)),
          text: typeof r.text === 'string' ? r.text.trim().slice(0, 240) : '',
          timestamp:
            typeof r.timestamp === 'number' && Number.isFinite(r.timestamp) && r.timestamp > 0
              ? Math.floor(r.timestamp)
              : fallbackNow,
          eventId: typeof r.eventId === 'string' ? r.eventId.trim().slice(0, 80) : '',
        }))
        .filter((r) => r.text || r.score !== null)
    : [];

  const discrepancies = Array.isArray(src.discrepancies)
    ? src.discrepancies
        .filter((d) => isPlainObject(d))
        .slice(0, 12)
        .map((d) => {
          const selfScore = d.selfScore === null || d.selfScore === undefined ? null : round1(clamp(d.selfScore, 0, 100, 50));
          const otherScore = d.otherScore === null || d.otherScore === undefined ? null : round1(clamp(d.otherScore, 0, 100, 50));
          const deltaSO =
            selfScore !== null && otherScore !== null
              ? round1(clamp(selfScore - otherScore, -100, 100, 0))
              : null;
          return {
            construct: typeof d.construct === 'string' ? d.construct.trim().slice(0, 60) : '自我认知',
            selfScore,
            otherScore,
            deltaSO,
            maskNote: typeof d.maskNote === 'string' ? d.maskNote.trim().slice(0, 200) : '',
          };
        })
    : [];

  return { records, discrepancies };
}

/** @param {unknown} raw */
export function normalizeManualLocks(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const rawPaths = Array.isArray(src.lockedPaths) ? src.lockedPaths : [];
  /** @type {string[]} */
  const lockedPaths = [];
  const seen = new Set();
  for (const item of rawPaths) {
    if (typeof item !== 'string') continue;
    const p = item.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    lockedPaths.push(p);
  }
  return {
    characterLocked: src.characterLocked === true,
    lockedPaths,
  };
}

/** @param {unknown} raw @param {number} fallbackNow */
export function normalizeHistoryEntry(raw, fallbackNow) {
  const src = isPlainObject(raw) ? raw : {};
  const validSources = new Set(['ai', 'local', 'manual', 'bootstrap']);
  return {
    id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createId('hist'),
    eventId: typeof src.eventId === 'string' ? src.eventId.trim().slice(0, 80) : '',
    timestamp:
      typeof src.timestamp === 'number' && Number.isFinite(src.timestamp) && src.timestamp > 0
        ? Math.floor(src.timestamp)
        : fallbackNow,
    source: validSources.has(src.source) ? src.source : 'ai',
    summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 220) : '',
    cues: normalizeStringArray(src.cues, 8),
    triggeredCaps: normalizeStringArray(src.triggeredCaps, 4),
    defenseUsed: typeof src.defenseUsed === 'string' ? src.defenseUsed.trim().slice(0, 80) : '',
  };
}

/** @param {unknown} raw */
export function normalizeChatKey(raw) {
  const s = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  const cleaned = s.replace(/[\r\n\t\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 160) : 'default_chat';
}

export const WORLD_TAG_KEYS = Object.freeze(['auto', 'universal', 'xianxia', 'ancient', 'modern', 'fantasy', 'scifi']);

/** @param {unknown} raw */
export function normalizeLocalizedPrimitives(raw) {
  if (!Array.isArray(raw)) return [];
  const validPres = new Set(['face_to_face', 'remote', 'any']);
  return raw
    .filter((item) => isPlainObject(item) && typeof item.localizedImpulse === 'string' && item.localizedImpulse.trim())
    .slice(0, 40)
    .map((item, idx) => {
      const ma = isPlainObject(item.minAffect) ? item.minAffect : {};
      return {
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId(`lprim_${idx}`),
        sourceId: typeof item.sourceId === 'string' ? item.sourceId.trim().slice(0, 40) : '',
        category: typeof item.category === 'string' && item.category.trim() ? item.category.trim().slice(0, 32) : 'verbal_flirt',
        worldTags: normalizeStringArray(item.worldTags, 6),
        requiredPresence: validPres.has(item.requiredPresence) ? item.requiredPresence : 'any',
        minTension: Math.round(clamp(item.minTension, 1, 5, 1)),
        maxTension: Math.round(clamp(item.maxTension, 1, 5, 2)),
        minAffect: {
          affection: round1(clamp(ma.affection, 0, 100, 0)),
          trust: round1(clamp(ma.trust, 0, 100, 0)),
          desire: round1(clamp(ma.desire, 0, 100, 0)),
          submission: round1(clamp(ma.submission, 0, 100, 0)),
          dependence: round1(clamp(ma.dependence, 0, 100, 0)),
        },
        allowedMoods: normalizeStringArray(item.allowedMoods, 8),
        localizedImpulse: item.localizedImpulse.trim().slice(0, 220),
      };
    });
}

/** @param {unknown} raw */
export function normalizeLongTermAffect(raw, fallbackRapport = null) {
  const src = isPlainObject(raw) ? raw : {};
  const rap = isPlainObject(fallbackRapport) ? fallbackRapport : {};
  const rawMeta = isPlainObject(src.syncMeta) ? src.syncMeta : {};

  /** @type {Record<string, any>} */
  const syncMeta = {};
  for (const key of LONG_TERM_AFFECT_KEYS) {
    const m = isPlainObject(rawMeta[key]) ? rawMeta[key] : {};
    syncMeta[key] = {
      policy: ['manual', 'local', 'bound'].includes(m.policy) ? m.policy : 'auto',
      mode: ['synced', 'manual', 'waiting'].includes(m.mode) ? m.mode : 'autonomous',
      binding: typeof m.binding === 'string' ? m.binding.slice(0, 768) : '',
      sourcePath: typeof m.sourcePath === 'string' ? m.sourcePath.slice(0, 240) : '',
      scaleMin: Number.isFinite(m.scaleMin) ? m.scaleMin : null,
      scaleMax: Number.isFinite(m.scaleMax) ? m.scaleMax : null,
      storyDelta: round1(clamp(m.storyDelta, -100, 100, 0)),
      storyBase: Number.isFinite(m.storyBase) ? m.storyBase : null,
      storyEvent: typeof m.storyEvent === 'string' ? m.storyEvent.slice(0,100) : '',
      cardValue: Number.isFinite(m.cardValue) ? m.cardValue : null,
      sourceKey: typeof m.sourceKey === 'string' ? m.sourceKey.trim().slice(0, 48) : '',
      sourceChannel: typeof m.sourceChannel === 'string' ? m.sourceChannel.trim().slice(0, 32) : '',
      lastSyncedAt:
        typeof m.lastSyncedAt === 'number' && Number.isFinite(m.lastSyncedAt) && m.lastSyncedAt > 0
          ? Math.floor(m.lastSyncedAt)
          : null,
    };
  }

  const syncedExtras = Array.isArray(src.syncedExtras)
    ? src.syncedExtras
        .filter((e) => isPlainObject(e) && typeof e.key === 'string' && e.key.trim())
        .slice(0, 16)
        .map((e) => ({
          key: e.key.trim().slice(0, 36),
          value: round1(clamp(e.value, -1000, 1000, 0)),
          min: Number.isFinite(Number(e.min)) ? Number(e.min) : 0,
          max: Number.isFinite(Number(e.max)) ? Number(e.max) : 100,
          source: typeof e.source === 'string' ? e.source.trim().slice(0, 32) : 'status_bar',
          lastSyncedAt:
            typeof e.lastSyncedAt === 'number' && Number.isFinite(e.lastSyncedAt) && e.lastSyncedAt > 0
              ? Math.floor(e.lastSyncedAt)
              : null,
        }))
    : [];

  return {
    affection: round1(clamp(src.affection ?? rap.intimacy, 0, 100, LONG_TERM_AFFECT_SPECS.affection.defaultVal)),
    trust: round1(clamp(src.trust, 0, 100, LONG_TERM_AFFECT_SPECS.trust.defaultVal)),
    desire: round1(clamp(src.desire, 0, 100, LONG_TERM_AFFECT_SPECS.desire.defaultVal)),
    submission: round1(clamp(src.submission, 0, 100, LONG_TERM_AFFECT_SPECS.submission.defaultVal)),
    dependence: round1(clamp(src.dependence ?? rap.dependence, 0, 100, LONG_TERM_AFFECT_SPECS.dependence.defaultVal)),
    templateMode: ['default','card'].includes(src.templateMode) ? src.templateMode : 'auto',
    cardTemplate: (Array.isArray(src.cardTemplate) ? src.cardTemplate : []).filter(x => isPlainObject(x) && typeof x.label === 'string' && Number.isFinite(x.raw)).slice(0,64).map(x => ({
      label: x.label.slice(0,64), raw: x.raw, display: String(x.display ?? x.raw).slice(0,48),
      min: Number.isFinite(x.min) ? x.min : 0, max: Number.isFinite(x.max) ? x.max : 100,
      axis: LONG_TERM_AFFECT_KEYS.includes(x.axis) ? x.axis : '', source: String(x.source || '').slice(0,180),
    })),
    templateFresh: src.templateFresh === true,
    syncMeta,
    syncedExtras,
  };
}

/** @param {unknown} raw */
export function normalizeRapport(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const addressLadder = Array.isArray(src.addressLadder)
    ? src.addressLadder
        .filter((item) => isPlainObject(item) && typeof item.term === 'string' && item.term.trim())
        .slice(0, 80)
        .map((item) => ({
          generated: item.generated === true,
          id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId('addr'),
          term: item.term.trim().slice(0, 24),
          when: typeof item.when === 'string' ? item.when.trim().slice(0, 80) : '',
          minIntimacy: round1(clamp(item.minIntimacy, 0, 100, 0)),
          moods: normalizeStringArray(item.moods, 6),
        }))
    : [];
  const rawSlice = isPlainObject(src.lifeSlice) ? src.lifeSlice : {};
  return {
    intimacy: round1(clamp(src.intimacy, 0, 100, 20)),
    playfulness: round1(clamp(src.playfulness, 0, 100, 40)),
    dependence: round1(clamp(src.dependence, 0, 100, 20)),
    addressLadder,
    removedTerms: normalizeStringArray(src.removedTerms, 500),
    lastAddressTerm: typeof src.lastAddressTerm === 'string' ? src.lastAddressTerm.trim().slice(0, 24) : '',
    lifeSlice: {
      date: typeof rawSlice.date === 'string' ? rawSlice.date.trim().slice(0, 20) : '',
      text: typeof rawSlice.text === 'string' ? rawSlice.text.trim().slice(0, 180) : '',
    },
  };
}

/** @param {unknown} raw @param {string} [chatKey] */
export function normalizeChatLiveliness(raw, chatKey = undefined) {
  const src = isPlainObject(raw) ? raw : {};
  const rawImp = isPlainObject(src.impulse) ? src.impulse : {};
  const log = Array.isArray(rawImp.log)
    ? rawImp.log
        .filter((item) => isPlainObject(item))
        .slice(-15)
        .map((item) => ({
          turnIndex: Math.max(0, Math.floor(clamp(item.turnIndex, 0, 1000000, 0))),
          characterName: typeof item.characterName === 'string' ? item.characterName.trim().slice(0, 40) : '',
          type: typeof item.type === 'string' ? item.type.trim().slice(0, 32) : '',
          primitiveId: typeof item.primitiveId === 'string' ? item.primitiveId.trim().slice(0, 48) : '',
          text: typeof item.text === 'string' ? item.text.trim().slice(0, 180) : '',
          timestamp:
            typeof item.timestamp === 'number' && Number.isFinite(item.timestamp) && item.timestamp > 0
              ? Math.floor(item.timestamp)
              : Date.now(),
        }))
    : [];

  const casualMemories = Array.isArray(src.casualMemories)
    ? src.casualMemories
        .filter((m) => isPlainObject(m) && typeof m.text === 'string' && m.text.trim())
        .slice(-30)
        .map((m) => ({
          id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : createId('cmem'),
          text: m.text.trim().slice(0, 160),
          owners: normalizeStringArray(m.owners, 12),
          kind: m.kind === 'promise' ? 'promise' : 'note',
          status: ['open','asked','done','cancelled'].includes(m.status) ? m.status : 'open',
          dueAt: Number.isFinite(m.dueAt) ? m.dueAt : null,
          overdue: m.overdue === true,
          sourceId: typeof m.sourceId === 'string' ? m.sourceId.slice(0,100) : '',
          lastRecallTurn: Number.isFinite(m.lastRecallTurn) ? m.lastRecallTurn : null,
          aboutWhom: typeof m.aboutWhom === 'string' ? m.aboutWhom.trim().slice(0, 40) : '用户',
          turnIndex: Math.max(0, Math.floor(clamp(m.turnIndex, 0, 1000000, 0))),
          createdAt:
            typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) && m.createdAt > 0
              ? Math.floor(m.createdAt)
              : Date.now(),
          salience: round1(clamp(m.salience, 0.1, 1, 0.5)),
          recalledCount: Math.max(0, Math.floor(clamp(m.recalledCount, 0, 100, 0))),
          lastRecalledAt:
            typeof m.lastRecalledAt === 'number' && Number.isFinite(m.lastRecalledAt) && m.lastRecalledAt > 0
              ? Math.floor(m.lastRecalledAt)
              : null,
        }))
    : [];

  const rawWpMeta = isPlainObject(src.worldPrimitivesMeta) ? src.worldPrimitivesMeta : {};
  const worldPrimitives = normalizeLocalizedPrimitives(src.worldPrimitives);

  return {
    chatKey: normalizeChatKey(chatKey || src.chatKey),
    turnIndex: Math.max(0, Math.floor(clamp(src.turnIndex, 0, 1000000, 0))),
    impulse: {
      lastTurn: Math.floor(clamp(rawImp.lastTurn, -999, 1000000, -99)),
      recentTypes: normalizeStringArray(rawImp.recentTypes, 5),
      log,
    },
    casualMemories,
    memoryInputs: normalizeStringArray(src.memoryInputs, 60),
    nextRecallTurn: Math.max(1, Math.floor(clamp(src.nextRecallTurn, 1, 1000000, 12))),
    worldPrimitives,
    worldPrimitivesMeta: {
      worldTag: typeof rawWpMeta.worldTag === 'string' ? rawWpMeta.worldTag.trim().slice(0, 24) : '',
      compiledAt:
        typeof rawWpMeta.compiledAt === 'number' && Number.isFinite(rawWpMeta.compiledAt) && rawWpMeta.compiledAt > 0
          ? Math.floor(rawWpMeta.compiledAt)
          : null,
      count: worldPrimitives.length,
    },
  };
}

/** @param {unknown} raw */
export function normalizeImmutableCore(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const locked = src.locked === true;
  const lockedAt =
    locked && typeof src.lockedAt === 'number' && Number.isFinite(src.lockedAt) && src.lockedAt > 0
      ? Math.floor(src.lockedAt)
      : null;
  return {
    summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 1200) : '',
    locked,
    lockedAt,
  };
}

/** @param {unknown} raw */
export function normalizeLiveProjection(raw) {
  const src = isPlainObject(raw) ? raw : {};
  const validSources = new Set(['ai', 'local', 'manual']);
  return {
    innerThought: typeof src.innerThought === 'string' ? src.innerThought.trim().slice(0, 320) : '',
    nextBehavior: typeof src.nextBehavior === 'string' ? src.nextBehavior.trim().slice(0, 320) : '',
    updatedAt:
      typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt) && src.updatedAt > 0
        ? Math.floor(src.updatedAt)
        : null,
    source: validSources.has(src.source) ? src.source : 'local',
    manualOverride: src.manualOverride === true,
  };
}

/**
 * 归一化单个角色的完整五层心理学 + LOTS 档案（纯函数，不修改入参）。
 * @param {unknown} raw
 * @param {{ now?: number, chatKey?: string, characterKey?: string, characterName?: string, characterId?: string }} [options={}]
 */
export function normalizeCharacterProfile(raw, options = {}) {
  const now =
    typeof options?.now === 'number' && Number.isFinite(options.now) && options.now > 0
      ? Math.floor(options.now)
      : Date.now();
  const src = isPlainObject(raw) ? raw : {};

  const chatKey = normalizeChatKey(options?.chatKey || src.chatKey);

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

  const rawMeta = isPlainObject(src.meta) ? src.meta : {};
  const createdAt =
    typeof rawMeta.createdAt === 'number' && Number.isFinite(rawMeta.createdAt) && rawMeta.createdAt > 0
      ? Math.floor(rawMeta.createdAt)
      : now;
  const updatedAt =
    typeof rawMeta.updatedAt === 'number' && Number.isFinite(rawMeta.updatedAt) && rawMeta.updatedAt >= createdAt
      ? Math.floor(rawMeta.updatedAt)
      : Math.max(createdAt, now);

  const history = Array.isArray(src.history)
    ? src.history.filter((h) => isPlainObject(h)).slice(-30).map((h) => normalizeHistoryEntry(h, now))
    : [];

  const rapport = normalizeRapport(src.rapport);
  const longTermAffect = normalizeLongTermAffect(src.longTermAffect, rapport);
  const localizedPrimitives = normalizeLocalizedPrimitives(src.localizedPrimitives);
  const rawLpMeta = isPlainObject(src.localizedPrimitivesMeta) ? src.localizedPrimitivesMeta : {};

  return {
    schemaVersion: ATLAS_SCHEMA_VERSION,
    chatKey,
    characterKey,
    characterId,
    characterName,
    layer1_temperament: normalizeTemperament(src.layer1_temperament),
    layer2_traits: normalizeTraits(src.layer2_traits),
    layer3_adaptations: normalizeAdaptations(src.layer3_adaptations),
    layer4_narrative: normalizeNarrative(src.layer4_narrative),
    layer5_ecology5p: normalizeEcology5P(src.layer5_ecology5p),
    rapport,
    longTermAffect,
    localizedPrimitives,
    localizedPrimitivesMeta: {
      worldTag: typeof rawLpMeta.worldTag === 'string' ? rawLpMeta.worldTag.trim().slice(0, 24) : '',
      compiledAt:
        typeof rawLpMeta.compiledAt === 'number' && Number.isFinite(rawLpMeta.compiledAt) && rawLpMeta.compiledAt > 0
          ? Math.floor(rawLpMeta.compiledAt)
          : null,
      count: localizedPrimitives.length,
    },
    immutableCore: normalizeImmutableCore(src.immutableCore),
    liveProjection: normalizeLiveProjection(src.liveProjection),
    lots: normalizeLots(src.lots, now),
    manualLocks: normalizeManualLocks(src.manualLocks),
    history,
    meta: {
      createdAt,
      updatedAt,
      bootstrappedAt:
        typeof rawMeta.bootstrappedAt === 'number' && rawMeta.bootstrappedAt > 0
          ? Math.floor(rawMeta.bootstrappedAt)
          : null,
      bootstrapSource: typeof rawMeta.bootstrapSource === 'string' ? rawMeta.bootstrapSource.trim() : '',
      turnCount: Math.max(0, Math.floor(clamp(rawMeta.turnCount, 0, 1000000, 0))),
      lastEventId: typeof rawMeta.lastEventId === 'string' ? rawMeta.lastEventId.trim().slice(0, 80) : '',
    },
  };
}

/** @param {{ now?: number, characterKey?: string, characterName?: string, characterId?: string }} [options={}] */
export function createDefaultCharacterProfile(options = {}) {
  return normalizeCharacterProfile({}, options);
}

/** @param {unknown} raw */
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

  const rawLive = isPlainObject(src.liveliness) ? src.liveliness : {};
  const expressionMode = rawLive.expressionMode === 'im' ? 'im' : 'narrative';
  const timeSource = rawLive.timeSource === 'real' ? 'real' : 'off';
  const innerThoughtMode = rawLive.innerThoughtMode === 'model_tag' ? 'model_tag' : 'external';
  const recallMin = Math.round(clamp(rawLive.recallEveryMin, 3, 40, 10));
  const recallMax = Math.round(clamp(rawLive.recallEveryMax, recallMin, 60, Math.max(recallMin, 16)));

  const worldTagOverride = WORLD_TAG_KEYS.includes(rawLive.worldTagOverride) ? rawLive.worldTagOverride : 'auto';

  return {
    schemaVersion: ATLAS_SCHEMA_VERSION,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    showFloatingHud: typeof src.showFloatingHud === 'boolean' ? src.showFloatingHud : true,
    autoEvaluateOnMessage: typeof src.autoEvaluateOnMessage === 'boolean' ? src.autoEvaluateOnMessage : true,
    blockedNames: normalizeStringArray(src.blockedNames, 10000),
    autoEnrollOnChat: typeof src.autoEnrollOnChat === 'boolean' ? src.autoEnrollOnChat : true,
    maxPromptChars: Math.round(clamp(src.maxPromptChars, 400, 3200, 1350)),
    liveliness: {
      enabled: typeof rawLive.enabled === 'boolean' ? rawLive.enabled : true,
      intimacyInteractionEnabled:
        typeof rawLive.intimacyInteractionEnabled === 'boolean' ? rawLive.intimacyInteractionEnabled : true,
      worldTagOverride,
      expressionMode,
      impulseBaseRate: round1(clamp(rawLive.impulseBaseRate, 0, 0.35, 0.15) * 100) / 100,
      impulseCooldownTurns: Math.round(clamp(rawLive.impulseCooldownTurns, 0, 10, 3)),
      recallEveryMin: recallMin,
      recallEveryMax: recallMax,
      timeSource,
      innerThoughtMode,
    },
    api: {
      name: typeof rawApi.name === 'string' && rawApi.name.trim() ? rawApi.name.trim() : '主力心理学推理 API',
      baseUrl:
        typeof rawApi.baseUrl === 'string'
          ? rawApi.baseUrl.trim().replace(/\/+$/, '')
          : 'https://api.openai.com/v1',
      apiKey: typeof rawApi.apiKey === 'string' ? rawApi.apiKey.trim() : '',
      model: typeof rawApi.model === 'string' ? rawApi.model.trim() : '',
      timeoutMs: Math.round(clamp(rawApi.timeoutMs === 20000 ? 180000 : rawApi.timeoutMs, 30000, 900000, 180000)),
      extraHeaders,
    },
  };
}

/** @param {Record<string, any>} [overrides={}] */
export function createDefaultSettings(overrides = {}) {
  return normalizeSettings(overrides);
}
