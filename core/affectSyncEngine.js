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
  if (!clean) return null;
  for (const group of CORE_SYNONYMS) {
    if (group.patterns.some((re) => re.test(clean))) return group.coreKey;
  }
  return null;
}

/**
 * 尝试把诸如 `75`、`75/100`、`75%`、`+65` 解析为数值。
 * @param {unknown} rawVal
 */
function parseNumericAttr(rawVal) {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
    return { value: rawVal, max: 100 };
  }
  if (typeof rawVal !== 'string') return null;
  const s = rawVal.trim();
  const ratio = /^([+-]?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(s);
  if (ratio) {
    const v = Number(ratio[1]);
    const mx = Number(ratio[2]);
    if (Number.isFinite(v) && Number.isFinite(mx) && mx > 0) {
      return { value: mx === 100 ? v : round1((v / mx) * 100), max: 100 };
    }
  }
  const num = /^([+-]?\d+(?:\.\d+)?)\s*%?$/.exec(s);
  if (num) {
    const v = Number(num[1]);
    if (Number.isFinite(v)) return { value: v, max: 100 };
  }
  return null;
}

/**
 * 从酒馆变量树（如 MVU `stat_data` / `TavernHelper.getVariables()` / `chatMetadata.variables`）中
 * 提取属于指定角色名的数值属性。
 * @param {string} characterName
 * @param {Record<string, any> | null} hostVariables
 */
export function extractAttributesFromVariables(characterName, hostVariables) {
  /** @type {Array<{ rawKey: string, value: number, source: string }>} */
  const out = [];
  const name = String(characterName || '').trim();
  if (!name || !isPlainObject(hostVariables)) return out;
  const nameLow = name.toLowerCase();

  const collectFromObj = (obj, sourceLabel, depth = 0) => {
    if (!isPlainObject(obj) || depth > 3) return;
    for (const [k, v] of Object.entries(obj)) {
      if (k.startsWith('$') || k.startsWith('_')) continue;
      if (isPlainObject(v)) {
        // 兼容 MVU 形如 { 好感度: { value: 65 } } 或嵌套子对象
        if ('value' in v) {
          const parsed = parseNumericAttr(v.value);
          if (parsed) {
            out.push({ rawKey: k, value: parsed.value, source: sourceLabel });
            continue;
          }
        }
        collectFromObj(v, sourceLabel, depth + 1);
      } else {
        const parsed = parseNumericAttr(v);
        if (parsed) {
          out.push({ rawKey: k, value: parsed.value, source: sourceLabel });
        }
      }
    }
  };

  // 递归查找与该角色同名的节点（例如 stat_data.苏灿灿 / characters.苏灿灿 / 苏灿灿）
  const visited = new Set();
  const scanForCharNode = (node, depth = 0) => {
    if (!isPlainObject(node) || depth > 4 || visited.has(node)) return;
    visited.add(node);
    for (const [k, v] of Object.entries(node)) {
      const kLow = k.trim().toLowerCase();
      if (isPlainObject(v) && (kLow === nameLow || (nameLow.length >= 2 && kLow.includes(nameLow)))) {
        collectFromObj(v, 'variables', 0);
      } else if (isPlainObject(v)) {
        scanForCharNode(v, depth + 1);
      } else if (kLow.startsWith(`${nameLow}.`) || kLow.startsWith(`${nameLow}_`) || kLow.startsWith(`${nameLow}:`)) {
        const subKey = k.slice(name.length + 1).trim();
        const parsed = parseNumericAttr(v);
        if (subKey && parsed) {
          out.push({ rawKey: subKey, value: parsed.value, source: 'variables' });
        }
      }
    }
  };

  scanForCharNode(hostVariables, 0);
  return out;
}

/**
 * 从最近助手消息的状态栏文本中解析属于指定角色名的数值属性。
 * 支持常见酒馆角色卡状态栏格式：
 * - `【苏灿灿】好感度：68 | 依赖度：45 | 醋意值：30`
 * - `苏灿灿 - 好感度: 68/100`
 * - 分块状态栏（标题行含角色名，后续若干行 `好感度：68`）
 *
 * @param {string} characterName
 * @param {Array<{ role?: string, content?: string }>} recentMessages
 */
export function extractAttributesFromStatusBar(characterName, recentMessages) {
  /** @type {Array<{ rawKey: string, value: number, source: string }>} */
  const out = [];
  const name = String(characterName || '').trim();
  if (!name || !Array.isArray(recentMessages) || recentMessages.length === 0) return out;

  const assistantMsgs = recentMessages
    .filter((m) => m && m.role !== 'user' && typeof m.content === 'string' && m.content.trim())
    .slice(-2)
    .reverse();

  const kvRe = /([\u4e00-\u9fa5A-Za-z_]{2,12})\s*[:：=]\s*([+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?%?)/g;

  for (const msg of assistantMsgs) {
    const lines = msg.content.split(/[\r\n]+/);
    let inCharBlock = false;
    let blockLinesLeft = 0;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (inCharBlock) blockLinesLeft -= 1;
        if (blockLinesLeft <= 0) inCharBlock = false;
        continue;
      }

      const mentionsThisChar = line.includes(name);
      // 检查是否进入了该角色的状态栏区块或单行状态
      if (mentionsThisChar) {
        inCharBlock = true;
        blockLinesLeft = 8;
      } else if (inCharBlock) {
        // 如果遇到另一个 `【某某】` 区块标题且不含当前角色名，则结束当前角色块
        if (/^[【\[<]/.test(line) && !mentionsThisChar) {
          inCharBlock = false;
          blockLinesLeft = 0;
          continue;
        }
        blockLinesLeft -= 1;
        if (blockLinesLeft <= 0) inCharBlock = false;
      }

      if (!inCharBlock) continue;

      kvRe.lastIndex = 0;
      let m;
      while ((m = kvRe.exec(line)) !== null) {
        const rawKey = m[1].trim();
        if (rawKey === name || IGNORED_VAR_KEY_RE.test(rawKey)) continue;
        const parsed = parseNumericAttr(m[2]);
        if (!parsed) continue;
        out.push({ rawKey, value: parsed.value, source: 'status_bar' });
      }
    }

    if (out.length > 0) break; // 取最近一条含状态栏的助手回复
  }

  return out;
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

  // 变量通道优先级高于状态栏文本解析
  const fromVars = extractAttributesFromVariables(profile?.characterName, sources.hostVariables || null);
  const fromBar = extractAttributesFromStatusBar(profile?.characterName, sources.recentMessages || []);
  const combined = [...fromVars, ...fromBar];

  if (combined.length === 0) {
    return { longTermAffect: base, syncedCoreKeys: [], syncedExtraKeys: [] };
  }

  /** @type {any} */
  const next = {
    ...base,
    syncMeta: { ...base.syncMeta },
    syncedExtras: [...base.syncedExtras],
  };

  /** @type {Set<string>} */
  const touchedCore = new Set();
  /** @type {Map<string, any>} */
  const extraMap = new Map(next.syncedExtras.map((e) => [e.key, e]));
  /** @type {string[]} */
  const syncedExtraKeys = [];

  for (const item of combined) {
    if (IGNORED_VAR_KEY_RE.test(item.rawKey)) continue;
    const coreKey = mapAttributeToCoreKey(item.rawKey);
    if (coreKey && !touchedCore.has(coreKey)) {
      touchedCore.add(coreKey);
      const spec = LONG_TERM_AFFECT_SPECS[coreKey];
      if (!isLocked(coreKey)) {
        next[coreKey] = round1(clamp(item.value, spec.min, spec.max, next[coreKey]));
      }
      next.syncMeta[coreKey] = {
        mode: 'synced',
        sourceKey: item.rawKey.slice(0, 48),
        sourceChannel: item.source,
        lastSyncedAt: nowMs,
      };
    } else if (!coreKey && EXTRA_AFFECT_ALLOW_RE.test(item.rawKey)) {
      if (!syncedExtraKeys.includes(item.rawKey)) {
        syncedExtraKeys.push(item.rawKey);
        extraMap.set(item.rawKey, {
          key: item.rawKey.slice(0, 36),
          value: round1(clamp(item.value, -1000, 1000, 0)),
          min: 0,
          max: 100,
          source: item.source,
          lastSyncedAt: nowMs,
        });
      }
    }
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
    // 核心双轨规则：已与角色卡同步（mode==='synced'）的维度绝不重复加减！
    if (base.syncMeta?.[key]?.mode === 'synced') continue;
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
  if (lt.affection >= 70) tags.push('深厚倾心');
  else if (lt.affection <= 20) tags.push('情感尚浅');

  if (lt.trust >= 70) tags.push('高度信任');
  else if (lt.trust <= 25) tags.push('心存防备');

  if (lt.desire >= 65) tags.push('明显渴望与占有欲');
  if (lt.submission >= 65) tags.push('易受对方牵制与顺从');
  if (lt.dependence >= 65) tags.push('心理高度依赖');

  const coreLine = `好感${Math.round(lt.affection)}、信任${Math.round(lt.trust)}、欲望${Math.round(lt.desire)}、被掌控${Math.round(lt.submission)}、依赖${Math.round(lt.dependence)}`;
  const tagText = tags.length > 0 ? `（${tags.join('，')}）` : '';
  const extrasText =
    lt.syncedExtras.length > 0
      ? `；同步属性：${lt.syncedExtras.slice(0, 4).map((e) => `${e.key}${Math.round(e.value)}`).join('、')}`
      : '';

  return `长期关系底色：${coreLine}${tagText}${extrasText}。`;
}
