import { listCardFields, readNumber } from './cardFields.js';
/**
 * @fileoverview PsycheAtlas v1.7 长期情感与关系底色同步引擎（零 DOM、零宿主耦合）。
 *
 * 实现双轨机制：
 * 1. 自动从酒馆变量（MVU / TavernHelper / chatMetadata.variables）与最近助手消息状态栏解析属于某角色的原生属性；
 * 2. 命中核心 5 维（affection/trust/desire/submission/dependence）时标记 mode='synced' 并实时对齐数值，插件不再重复加减；
 * 3. 命中角色卡自带的额外数值属性（如堕落度、醋意值、忠诚度、黑化值等）时收入 syncedExtras[] 保持时刻同步；
 * 4. 角色卡没有的属性保持 mode='autonomous'，由插件结合每轮情景慢速自主演化。
 */

import {
  LONG_TERM_AFFECT_KEYS,
  LONG_TERM_AFFECT_SPECS,
  clamp,
  isPlainObject,
  normalizeLongTermAffect,
  round1,
} from './schema.js';

/** @type {Array<{ coreKey: string, patterns: RegExp[] }>} */
const CORE_SYNONYMS = [
  {
    coreKey: 'affection',
    patterns: [/好感度?/, /爱意/, /喜爱度?/, /亲密度?/, /倾心度?/, /^affection$/i, /^favor(?:ability)?$/i, /^liking$/i, /^love$/i],
  },
  {
    coreKey: 'trust',
    patterns: [/信任度?/, /信赖度?/, /安全感/, /^trust$/i, /^reliability$/i],
  },
  {
    coreKey: 'desire',
    patterns: [/欲望度?/, /情欲/, /占有欲/, /渴望度?/, /心动值?/, /性欲/, /^desire$/i, /^lust$/i, /^craving$/i],
  },
  {
    coreKey: 'submission',
    patterns: [/被掌控度?/, /掌控度?/, /顺从度?/, /服从度?/, /屈服度?/, /支配度?/, /驯服度?/, /^submission$/i, /^obedience$/i, /^controlled$/i],
  },
  {
    coreKey: 'dependence',
    patterns: [/依赖度?/, /黏人度?/, /依恋度?/, /眷恋度?/, /^dependence$/i, /^dependency$/i, /^attachment$/i],
  },
];

// 明确允许收入 syncedExtras 的角色卡常见情感/关系扩展属性词根（过滤掉生命值/金币/日期/等级等非心理数值）
const EXTRA_AFFECT_ALLOW_RE =
  /堕落|黑化|醋意|嫉妒|忠诚|敬畏|畏惧|羞耻|屈辱|爱慕|沉沦|执念|动摇|戒心|防备|警惕|敌意|厌恶|愧疚|宠溺|占有|愉悦|兴奋|敏感|心防|好感|信任|欲望|顺从|依赖|掌控/;

const IGNORED_VAR_KEY_RE =
  /^(?:id|uid|key|name|date|time|turn|hp|mp|exp|level|lv|gold|money|age|height|weight|日期|时间|回合|生命|血量|灵力|修为|境界|年龄|身高|体重|金币|灵石|坐标|地点)$/i;

/**
 * 将任意角色卡属性名映射到核心 5 维（未命中返回 null）。
 * @param {string} rawKey
 * @returns {string | null}
 */
export function mapAttributeToCoreKey(rawKey) {
  const clean = String(rawKey || '').trim().replace(/[【】\[\]()（）:：\s]/g, '');
  if (!clean || /变化|增量|上限|下限|最大|最小|阈值|倍率|加成|目标|历史|初始|增减|delta|max|min/i.test(clean)) return null;
  for (const group of CORE_SYNONYMS) {
    if (group.patterns.some((re) => re.test(clean))) return group.coreKey;
  }
  return null;
}

export function extractAttributesFromVariables(characterName, hostVariables) {
  return listCardFields(characterName, hostVariables).filter(field => field.matched);
}

// A block ends at the next speaker, including two named panels on one line.
// Ordinary mentions in story text must never transfer another person's stats.
export function extractAttributesFromStatusBar(characterName, recentMessages, singleName = '') {
  const out = [];
  const name = String(characterName || '').trim();
  if (!name || !Array.isArray(recentMessages)) return out;
  const msg = recentMessages.filter(m => m && m.role !== 'user' && m.role !== 'system' &&
    typeof m.content === 'string' && m.content.trim()).at(-1);
  if (!msg) return out;
  const plain = msg.content.slice(-40000)
    .replace(/<(think|UpdateVariable|analysis|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(?:br|\/tr|\/p|\/div)\b[^>]*>/gi, '\n').replace(/<[^>]{1,120}>/g, ' ')
    .replace(/[*\x60"]/g, '').replace(/([【\[])/g, '\n$1');
  const kv = /([\u3400-\u9fffA-Za-z_]{2,16})\s*(?:[:：=]|\|)\s*([+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?[%％]?)/g;
  let ttl = singleName === name || msg.name === name ? 1000 : 0;
  for (let line of plain.split(/[\r\n]+/)) {
    line = line.trim();
    if (!line) continue;
    const head = /^(?:#{1,5}\s*)?(?:[【\[]([^】\]]{1,36})[】\]]|(?:姓名|名字|角色名|角色|人物)\s*[:：]\s*([^\s|，,]+)|([^\s|:：]{1,24})\s*(?:[-—|｜]|[:：](?!\s*[-+\d])))/.exec(line);
    if (head) {
      const who = (head[1] || head[2] || head[3]).trim().replace(/(?:的?状态栏?|的?属性)$/, '');
      if (who && !/^(?:状态栏?|关系|情感|对玩家|对用户)$/.test(who) && !mapAttributeToCoreKey(who)) {
        ttl = who === name ? 9 : 0;
        line = line.slice(head[0].length);
      }
    } else if (line === name) ttl = 9;
    if (ttl-- <= 0) continue;
    for (const match of line.matchAll(kv)) {
      const rawKey = match[1], parsed = readNumber(match[2]);
      if (!parsed || IGNORED_VAR_KEY_RE.test(rawKey)) continue;
      out.push({ ...parsed, rawKey, source: 'status_bar', sourcePath: '状态栏 · ' + rawKey,
        id: JSON.stringify(['状态栏',rawKey]), writable: false });
    }
  }
  return out;
}

export function affectCandidates(profile, sources) {
  const name = profile.characterName;
  const host = sources.hostVariables;
  const vars = listCardFields(name, host);
  const bars = extractAttributesFromStatusBar(name, sources.recentMessages, host?.singleName);
  return [...vars, ...bars.map(item => ({ ...item, matched: true }))];
}

/**
 * 将从酒馆变量与状态栏探测到的原生属性，同步到角色的 `longTermAffect`：
 * - 命中的核心 5 维自动标记 `mode: 'synced'` 并对齐最新值（未锁定时）；
 * - 命中的额外情感/关系属性写入 `syncedExtras[]`；
 * - 未命中的维度维持原值（若之前未同步则保持 `mode: 'autonomous'`）。
 *
 * @param {any} profile
 * @param {{ hostVariables?: Record<string, any> | null, recentMessages?: Array<any>, nowMs?: number }} [sources={}]
 */
export function syncLongTermAffectFromSources(profile, sources = {}) {
  const nowMs = typeof sources.nowMs === 'number' && sources.nowMs > 0 ? Math.floor(sources.nowMs) : Date.now();
  const base = normalizeLongTermAffect(profile?.longTermAffect, profile?.rapport);
  const locks = new Set(profile?.manualLocks?.lockedPaths || []);
  const allLocked = profile?.manualLocks?.characterLocked === true;
  const isLocked = (path) => allLocked || locks.has('longTermAffect') || locks.has(path) || locks.has(`longTermAffect.${path}`);

  const candidates = sources.candidates || affectCandidates(profile, sources);
  const next = { ...base, syncMeta: { ...base.syncMeta } };
  const touchedCore = new Set();
  const extraMap = new Map(base.syncedExtras.map(e => [e.key, e]));
  const syncedExtraKeys = [];
  const auto = candidates.filter(field => field.matched);
  // Explicitly named paths win over unscoped fields within the same source.
  const rank = field => (['楼层','聊天','角色卡','变量','状态栏'].indexOf(field.scope || '状态栏') * 2) + (field.direct ? 0 : 1);
  auto.sort((a,b) => rank(a) - rank(b));
  for (const key of LONG_TERM_AFFECT_KEYS) {
    const prev = base.syncMeta[key];
    const manual = prev.policy === 'manual';
    const bound = prev.policy === 'bound' || (manual && prev.binding);
    const item = bound ? candidates.find(field => field.id === prev.binding)
      : auto.find(field => mapAttributeToCoreKey(field.rawKey) === key);
    if (allLocked) continue;
    if (prev.policy === 'local') {
      next.syncMeta[key] = { ...prev, mode: 'autonomous', cardValue: null };
      continue;
    }
    if (!item) {
      next.syncMeta[key] = { ...prev, cardValue: null, mode: manual ? 'manual'
        : bound || prev.lastSyncedAt ? 'waiting' : 'autonomous' };
      continue;
    }
    const scaled = bound && prev.scaleMax > prev.scaleMin && prev.scaleMin != null
      ? 100 * (item.raw - prev.scaleMin) / (prev.scaleMax - prev.scaleMin) : item.value;
    const value = round1(clamp(scaled, 0, 100, next[key]));
    const blocked = manual || isLocked(key);
    if (!blocked) {
      next[key] = value;
      touchedCore.add(key);
    }
    next.syncMeta[key] = {
      ...prev, mode: manual ? 'manual' : 'synced', sourceKey: item.rawKey.slice(0,48),
      sourceChannel: item.source, sourcePath: item.sourcePath, cardValue: value,
      lastSyncedAt: blocked ? prev.lastSyncedAt : nowMs,
    };
  }
  for (const item of auto) {
    if (allLocked || locks.has('longTermAffect') || IGNORED_VAR_KEY_RE.test(item.rawKey) ||
        mapAttributeToCoreKey(item.rawKey) || !EXTRA_AFFECT_ALLOW_RE.test(item.rawKey) ||
        syncedExtraKeys.includes(item.rawKey)) continue;
    syncedExtraKeys.push(item.rawKey);
    extraMap.set(item.rawKey, {
      key: item.rawKey.slice(0,36), value: round1(clamp(item.value,-1000,1000,0)),
      min: 0, max: 100, source: item.source, lastSyncedAt: nowMs,
    });
  }

  next.syncedExtras = Array.from(extraMap.values()).slice(0, 16);

  return {
    longTermAffect: normalizeLongTermAffect(next, profile?.rapport),
    syncedCoreKeys: Array.from(touchedCore),
    syncedExtraKeys,
  };
}

/**
 * 对所有未与角色卡同步（mode==='autonomous'）且未手动锁定的长期情感维度，
 * 按本轮情景线索与可选 AI 增量进行缓慢、有界的自主演化。
 */
export function evolveAutonomousLongTermAffect(profile, cues = [], aiDelta = null, locks = new Set()) {
  const base = normalizeLongTermAffect(profile?.longTermAffect, profile?.rapport);
  const deltaSrc = isPlainObject(aiDelta) ? aiDelta : {};
  const isLocked = (key) => locks.has(key) || locks.has(`longTermAffect.${key}`) || locks.has('longTermAffect');

  const cueMax = (types) => {
    let mx = 0;
    for (const c of Array.isArray(cues) ? cues : []) {
      if (c && types.includes(c.type)) {
        mx = Math.max(mx, clamp(c.intensity, 0, 1, 0));
      }
    }
    return mx;
  };

  const support = cueMax(['relatedness_support', 'sincere_repair', 'autonomy_support']);
  const reward = cueMax(['reward', 'competence_support']);
  const reject = cueMax(['rejection', 'relatedness_thwart']);
  const pressure = cueMax(['autonomy_thwart', 'direct_threat', 'intrusion']);
  const crit = cueMax(['public_criticism', 'competence_thwart']);

  /** @type {Record<string, number>} */
  const rawDeltas = {
    affection: clamp(support * 1.6 + reward * 0.8 - reject * 1.8 - crit * 0.8 + clamp(deltaSrc.affectionDelta, -2.5, 2.5, 0), -2.5, 2.5, 0),
    trust: clamp(support * 1.5 - reject * 1.6 - pressure * 1.2 + clamp(deltaSrc.trustDelta, -2.5, 2.5, 0), -2.5, 2.5, 0),
    desire: clamp((support * 0.9 + reward * 0.5) * (base.affection >= 35 ? 1.15 : 0.6) - reject * 1.0 + clamp(deltaSrc.desireDelta, -3, 3, 0), -3, 3, 0),
    submission: clamp(pressure * 1.4 + (base.dependence >= 55 ? support * 0.4 : 0) - cueMax(['autonomy_support']) * 0.6 + clamp(deltaSrc.submissionDelta, -3, 3, 0), -3, 3, 0),
    dependence: clamp(support * 1.2 + (base.affection >= 50 ? 0.4 : 0) * support - reject * 1.0 + clamp(deltaSrc.dependenceDelta, -2.5, 2.5, 0), -2.5, 2.5, 0),
  };

  const next = { ...base };
  for (const key of LONG_TERM_AFFECT_KEYS) {
    // Never apply drift on top of manual, linked or temporarily missing values.
    if (base.syncMeta[key].mode !== 'autonomous' || ['manual','bound'].includes(base.syncMeta[key].policy)) continue;
    if (isLocked(key)) continue;
    const spec = LONG_TERM_AFFECT_SPECS[key];
    next[key] = round1(clamp(base[key] + rawDeltas[key], spec.min, spec.max, base[key]));
  }

  return normalizeLongTermAffect(next, profile?.rapport);
}

/**
 * 将长期情感底色编译为精炼的自然语言摘要，供导演指令注入。
 * @param {any} profile
 */
export function summarizeLongTermSubstrate(profile) {
  const lt = normalizeLongTermAffect(profile?.longTermAffect, profile?.rapport);
  const tags = [];
  if (lt.affection >= 75) tags.push('特别在意');
  else if (lt.affection <= 20) tags.push('情感尚浅');

  if (lt.trust >= 70) tags.push('高度信任');
  else if (lt.trust <= 25) tags.push('心存防备');

  if (lt.desire >= 70) tags.push('渴望靠近');
  if (lt.submission >= 70) tags.push('易受对方影响');
  if (lt.dependence >= 70) tags.push('心理高度依赖');

  const coreLine = `好感${Math.round(lt.affection)}、信任${Math.round(lt.trust)}、欲望${Math.round(lt.desire)}、被掌控${Math.round(lt.submission)}、依赖${Math.round(lt.dependence)}`;
  const tagText = tags.length > 0 ? `（${tags.join('，')}）` : '';
  const extrasText =
    lt.syncedExtras.length > 0
      ? `；同步属性：${lt.syncedExtras.slice(0, 4).map((e) => `${e.key}${Math.round(e.value)}`).join('、')}`
      : '';

  return `长期关系底色：${coreLine}${tagText}${extrasText}。`;
}
