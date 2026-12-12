import { pickFollowUp } from './conversationMemory.js';
/**
 * @fileoverview PsycheAtlas「活人感」纯逻辑引擎（零 DOM、零宿主耦合、支持可注入 rng 单测）。
 *
 * 覆盖：
 * 1. 情绪标签推导（由连续数值 + HEXACO 特质偏置自然涌现，不存死值）；
 * 2. 泛化称呼谱选择（基于亲密度门槛 + 当前情绪匹配 + 上一轮惯性，绝不写死固定称呼）；
 * 3. 状态加权随机脉冲调度器（含冷却、近 3 次去重降权、高张力安全阀、swipe 重掷）；
 * 4. 随口记忆衰减与随机翻旧账调度；
 * 5. 可选现实时间感（默认关闭，尊重剧情自身时间线）；
 * 6. 按表达模式区分的反模板轻约束（默认叙事模式，绝不输出 IM 短句/错别字）；
 * 7. 每日虚拟生活切片生成与 `<inner_thought>` 标签解析。
 */

import { clamp, createId, normalizeChatLiveliness, normalizeLongTermAffect, normalizeRapport, round1 } from './schema.js';
import {
  INTIMACY_CATEGORY_LABELS,
  detectSceneContext,
  formatEscapeHatchPrompt,
  selectIntimacyPrimitive,
} from './intimacyPrimitives.js';

export const MOOD_LABELS = Object.freeze({
  playful: '想逗弄/拉扯',
  clingy: '黏人/心软',
  tsundere: '嘴硬/别扭',
  lazy: '慵懒/微倦',
  excited: '兴致高涨',
  admiring: '信任/欣赏',
  annoyed: '烦躁/不耐',
  guarded: '戒备/冷淡',
  serious: '认真/克制',
  calm: '平稳/松弛',
});

export const IMPULSE_TYPE_LABELS = Object.freeze({
  topic_interrupt: '话题打断',
  playful_tease: '情绪反转逗弄',
  sudden_care: '突袭关心',
  share_slice: '分享生活切片',
  casual_recall: '随口翻旧账',
  intimacy_primitive: '亲密行为互动',
});

const NARRATIVE_ANTI_TEMPLATE = Object.freeze([
  '本轮结尾不必刻意用反问句收尾，可自然停在动作、神态或半句话上。',
  '不必逐条回应对方话里的每个细节，可只抓住最在意的一点顺势接话。',
  '可先用神态、目光或手头小动作带出真实情绪，再开口说话。',
  '允许保留一点没说透的留白或轻微跑题，不要像客服一样把逻辑闭环。',
  '若当下情绪未平或兴致缺缺，允许语气简短或略带敷衍，不必强行热情。',
]);

const IM_ANTI_TEMPLATE = Object.freeze([
  '用 2~4 句自然口语短句回应，可省略主语，不必像写作文一样段落工整。',
  '允许先抛一个简短语气词或停顿再接正话，结尾不必刻意反问。',
  '不必把对方每句话都接住，顺着最想回的那句随口接即可。',
]);

/**
 * 从连续情绪状态 + 关系表现 + HEXACO 特质偏置推导当前自然情绪标签。
 * 同样的情绪状态，在不同性格角色上会自然分化出不同标签。
 * @param {any} profile
 */
export function deriveMoodTag(profile) {
  const st = profile?.layer3_adaptations?.state || {};
  const rap = normalizeRapport(profile?.rapport);
  const hex = profile?.layer2_traits?.hexaco || {};

  const val = clamp(st.valence, -100, 100, 0);
  const aro = clamp(st.arousal, 0, 100, 28);
  const ene = clamp(st.energy, 0, 100, 78);
  const ten = clamp(st.tension, 0, 100, 18);

  const agree = clamp(hex.agreeableness, 0, 100, 50);
  const extra = clamp(hex.extraversion, 0, 100, 50);
  const emo = clamp(hex.emotionality, 0, 100, 50);

  /** @type {Record<string, number>} */
  const scores = {
    guarded: (ten >= 55 ? (ten - 45) * 1.15 : 0) + (val < -10 ? Math.abs(val) * 0.35 : 0) + (100 - agree) * 0.25,
    annoyed: (val <= -20 ? Math.abs(val) * 0.9 : 0) + (aro >= 50 ? (aro - 40) * 0.6 : 0) + (100 - agree) * 0.45,
    clingy:
      (rap.intimacy >= 45 ? (rap.intimacy - 35) * 0.65 : 0) +
      rap.dependence * 0.75 +
      (val >= -5 ? Math.max(0, val + 15) * 0.35 : 0) +
      emo * 0.28 -
      (ten >= 70 ? 25 : 0),
    tsundere:
      (val >= 5 ? val * 0.55 : 0) +
      (rap.intimacy >= 30 ? 18 : 0) +
      (100 - agree) * 0.55 +
      (100 - extra) * 0.35 +
      rap.playfulness * 0.25,
    playful:
      rap.playfulness * 0.85 +
      (val >= 0 ? val * 0.4 : -25) +
      extra * 0.32 +
      (ene >= 45 ? 10 : -15) -
      (ten >= 65 ? 35 : 0),
    excited: (aro >= 58 ? (aro - 45) * 1.1 : 0) + (val >= 20 ? val * 0.75 : 0) + extra * 0.25,
    lazy: (ene <= 45 ? (55 - ene) * 1.35 : 0) + (aro <= 40 ? (45 - aro) * 0.45 : 0) - (ten >= 60 ? 30 : 0),
    admiring: (val >= 15 ? val * 0.5 : 0) + agree * 0.35 + (rap.intimacy >= 25 && rap.intimacy <= 70 ? 18 : 0),
    serious: (ten >= 35 && ten < 65 ? 28 : 0) + (clamp(hex.conscientiousness, 0, 100, 50) - 40) * 0.5,
    calm: 32 - Math.abs(val) * 0.25 - Math.max(0, ten - 25) * 0.45,
  };

  let bestTag = 'calm';
  let bestScore = -Infinity;
  for (const [tag, sc] of Object.entries(scores)) {
    if (sc > bestScore) {
      bestScore = sc;
      bestTag = tag;
    }
  }

  return {
    tag: bestTag,
    label: MOOD_LABELS[bestTag] || '平稳',
    score: round1(bestScore),
  };
}

/**
 * 在角色自带称呼谱（addressLadder）中按亲密度门槛、情绪匹配与上一轮惯性选出本轮称呼倾向。
 * 若该角色未配置称呼谱，绝不硬编固定称呼。
 * @param {any} profile
 * @param {{ tag: string, label: string }} moodInfo
 */
export function selectAddressTerm(profile, moodInfo) {
  const rap = normalizeRapport(profile?.rapport);
  const ladder = rap.addressLadder;
  if (!Array.isArray(ladder) || ladder.length === 0) {
    return { term: '', when: '', line: '' };
  }

  const eligible = ladder.filter((item) => rap.intimacy >= clamp(item.minIntimacy, 0, 100, 0));
  if (eligible.length === 0) {
    return { term: '', when: '', line: '' };
  }
  const pool = eligible;

  let chosen = pool[0];
  let bestScore = -Infinity;
  for (const item of pool) {
    let sc = 10;
    const moods = Array.isArray(item.moods) ? item.moods : [];
    if (moods.includes(moodInfo.tag)) sc += 24;
    if (item.generated && moods.length && !moods.includes(moodInfo.tag)) sc -= 30;
    if (item.generated && item.minIntimacy >= 85 && profile.longTermAffect?.trust < 55) continue;
    if (item.term === rap.lastAddressTerm) sc += item.generated ? -2 : 6; // 轻度惯性，避免每轮突兀乱换
    // 亲密度越接近该条目门槛之上，优先级略高（自然升级）
    sc += clamp(item.minIntimacy, 0, 100, 0) * 0.12;
    if (sc > bestScore) {
      bestScore = sc;
      chosen = item;
    }
  }

  if (bestScore < 0) return { term:'', when:'', line:'' };
  const reason = chosen.when ? `（${chosen.when}）` : '';
  return {
    term: chosen.term,
    when: chosen.when,
    line: `称呼倾向：此刻更自然地称呼对方为「${chosen.term}」${reason}`,
  };
}

/**
 * 可选现实时间感（默认 timeSource='off' 时返回空串，绝不干扰剧情自身时间线）。
 * @param {'off' | 'real'} timeSource
 * @param {number} [nowMs]
 */
export function buildTimeFeelHint(timeSource, nowMs = Date.now()) {
  if (timeSource !== 'real') return { text: '', energyOffset: 0, period: 'off' };
  const d = new Date(nowMs);
  const hour = d.getHours();
  const minute = String(d.getMinutes()).padStart(2, '0');
  const hh = String(hour).padStart(2, '0');
  const dayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const dayLabel = dayNames[d.getDay()] || '';
  const isWeekend = d.getDay() === 0 || d.getDay() === 6;

  let period = 'day';
  let desc = '白昼清醒';
  let energyOffset = 0;
  if (hour >= 0 && hour < 6) {
    period = 'late_night';
    desc = '深夜犯困但还醒着，防备略松';
    energyOffset = -5;
  } else if (hour >= 6 && hour < 10) {
    period = 'morning';
    desc = isWeekend ? '周末清晨刚醒不久的微迷糊' : '清晨刚进入状态';
    energyOffset = 2;
  } else if (hour >= 11 && hour < 14) {
    period = 'noon';
    desc = '午间饭点前后';
    energyOffset = 1;
  } else if (hour >= 14 && hour < 18) {
    period = 'afternoon';
    desc = isWeekend ? '周末午后松弛慵懒' : '下午略带疲意';
    energyOffset = -1;
  } else if (hour >= 18 && hour < 22) {
    period = 'evening';
    desc = '傍晚到夜间，节奏慢下来';
    energyOffset = 0;
  } else {
    period = 'night';
    desc = '夜深了，语气更私密放松';
    energyOffset = -3;
  }

  return {
    text: `时间感：${dayLabel} ${hh}:${minute}，${desc}`,
    energyOffset,
    period,
  };
}

/**
 * 从随口记忆库中按「越久未提 + 越非核心 + 时间衰减」加权挑选一条用于翻旧账。
 * @param {any} chatLiveliness
 * @param {number} currentTurn
 * @param {() => number} [rng]
 */
export function selectCasualMemoryForRecall(chatLiveliness, currentTurn, rng = Math.random) {
  const list = Array.isArray(chatLiveliness?.casualMemories) ? chatLiveliness.casualMemories : [];
  if (list.length === 0) return null;

  // 只抽取至少隔了 2 轮以上的旧事，避免刚说完就复读
  const candidates = list.filter((m) => m.kind !== 'promise' && (!m.lastRecallTurn || currentTurn - m.lastRecallTurn >= 5) && currentTurn - (m.turnIndex || 0) >= 2 && m.recalledCount < 3);
  if (candidates.length === 0) return null;

  const weighted = candidates.map((m) => {
    const ageTurns = Math.max(1, currentTurn - (m.turnIndex || 0));
    const freshPenalty = m.recalledCount > 0 ? 0.35 / m.recalledCount : 1;
    const nonCoreBonus = 1.2 - clamp(m.salience, 0.1, 1, 0.5) * 0.4;
    const w = Math.min(4, Math.log2(ageTurns + 1)) * freshPenalty * nonCoreBonus;
    return { m, w: Math.max(0.05, w) };
  });

  const total = weighted.reduce((acc, item) => acc + item.w, 0);
  let r = clamp(typeof rng === 'function' ? rng() : Math.random(), 0, 0.999999, 0.5) * total;
  for (const item of weighted) {
    r -= item.w;
    if (r <= 0) return item.m;
  }
  return weighted[weighted.length - 1].m;
}

/**
 * 依据角色世界书微系统生态生成一条轻量虚拟生活切片（本地兜底，按日缓存）。
 * @param {any} profile
 * @param {string} dateStr
 * @param {() => number} [rng]
 */
export function synthesizeDailyLifeSlice(profile, dateStr, rng = Math.random) {
  const micro = String(profile?.layer5_ecology5p?.ecology?.microsystem || '').trim();
  const core = String(profile?.immutableCore?.summary || '').trim();
  const fallbackPool = [
    '刚才顺手收拾了下随身物件，发现一件许久没用过的小东西',
    '方才路过街角时注意到一件挺有意思的小插曲，正想找机会顺口提一嘴',
    '刚才喝到一口不太合胃口的茶水，心里还在暗自嘀咕',
    '忙完手头一小段琐事后稍微走神了片刻',
  ];
  const idx = Math.floor(clamp(typeof rng === 'function' ? rng() : Math.random(), 0, 0.9999, 0) * fallbackPool.length);
  const base = fallbackPool[idx] || fallbackPool[0];
  const text = micro ? `在日常环境（${micro.slice(0, 28)}）里，${base}` : core ? `${base}` : base;
  return { date: dateStr, text: text.slice(0, 160) };
}

/**
 * 状态加权随机脉冲调度器：
 * - 实际触发率随精力、逗弄欲、张力平滑调节，上限 0.35；
 * - 受冷却回合保护；高张力（>=80）自动禁用逗弄/话题打断；
 * - 最近 3 次出现过的类型降权；
 * - 若已到翻旧账轮次且存在可用随口记忆，优先触发 casual_recall。
 *
 * @param {any} profile
 * @param {any} chatLiveliness
 * @param {any} settings
 * @param {{ rng?: () => number, nowMs?: number, isSwipe?: boolean }} [options={}]
 */
export function rollStochasticImpulse(profile, chatLiveliness, settings, options = {}) {
  const liveCfg = settings?.liveliness || {};
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const currentTurn = Math.max(1, Math.floor(clamp(chatLiveliness?.turnIndex, 0, 1000000, 0)) + (options.isSwipe ? 0 : 1));
  const lastTurn = Math.floor(clamp(chatLiveliness?.impulse?.lastTurn, -999, 1000000, -99));
  const cooldown = Math.round(clamp(liveCfg.impulseCooldownTurns, 0, 10, 3));
  const baseRate = clamp(liveCfg.impulseBaseRate, 0, 0.35, 0.15);

  const st = profile?.layer3_adaptations?.state || {};
  const rap = normalizeRapport(profile?.rapport);
  const lt = normalizeLongTermAffect(profile?.longTermAffect, rap);
  const energy = clamp(st.energy, 0, 100, 78);
  const tension = clamp(st.tension, 0, 100, 18);
  const moodInfo = options.moodInfo || deriveMoodTag(profile);
  const sceneContext =
    options.sceneContext ||
    detectSceneContext({
      worldText: options.worldText || '',
      recentText: options.recentText || '',
      stateTension: tension,
      worldTagOverride: liveCfg.worldTagOverride || 'auto',
    });

  // 1) 到点随口翻旧账（高紧张度 Lv.4~5 自动熔断，避免渡劫/战斗时突然翻旧账）
  const nextRecallTurn = Math.floor(clamp(chatLiveliness?.nextRecallTurn, 1, 1000000, 12));
  const safe = sceneContext.tensionLevel <= 3 && tension < 75 && !options.isSwipe;
  const follow = safe ? pickFollowUp(chatLiveliness, profile.characterKey,
    { ...options, realTime: liveCfg.timeSource === 'real' }, currentTurn) : null;
  const poolForActor = (chatLiveliness?.casualMemories || []).filter(m =>
    ((!m.owners?.length && !m.sourceId) || m.owners?.includes(profile.characterKey)) && (!options.sourceId || m.sourceId !== options.sourceId));
  const dueRecallMem = follow?.memory || (safe && currentTurn >= nextRecallTurn
    ? selectCasualMemoryForRecall({ casualMemories: poolForActor }, currentTurn, rng) : null);
  if (dueRecallMem) {
    return {
      triggered: true, probability: 1, type: 'casual_recall',
      label: dueRecallMem.kind === 'promise' ? '约定跟进' : IMPULSE_TYPE_LABELS.casual_recall,
      recalledMemory: dueRecallMem, primitiveId: '',
      promptLine: follow?.line || '潜意识冲动（翻旧账）：顺着聊天间隙，想起对方提过的「' + dueRecallMem.text.slice(0,60) + '」，自然问一句后续。'
    };
  }

  // 2) 冷却检查
  if (baseRate <= 0 || currentTurn - lastTurn <= cooldown) {
    return { triggered: false, probability: 0, type: '', label: '', recalledMemory: null, primitiveId: '', promptLine: '' };
  }

  // 3) 状态加权触发概率
  const tensionDamp = sceneContext.tensionLevel >= 4 || tension >= 80 ? 0.45 : tension >= 60 ? 0.7 : 1.0;
  const prob = round1(clamp(baseRate * (0.6 + energy / 100) * (0.7 + rap.playfulness / 100) * tensionDamp, 0, 0.35, 0) * 1000) / 1000;
  const roll = clamp(rng(), 0, 1, 0.5);
  if (roll >= prob) {
    return { triggered: false, probability: prob, type: '', label: '', recalledMemory: null, primitiveId: '', promptLine: '' };
  }

  // 4) 统一冲动槽事件池（高紧张度 Lv.4~5 硬熔断一切日常玩闹，仅允许危机羁绊或关切）
  const recentTypes = Array.isArray(chatLiveliness?.impulse?.recentTypes) ? chatLiveliness.impulse.recentTypes.slice(-3) : [];
  const downWeight = (t, w) => (recentTypes.includes(t) ? w * 0.25 : w);
  const timeInfo = buildTimeFeelHint(liveCfg.timeSource === 'real' ? 'real' : 'off', options.nowMs);
  const sliceText = rap.lifeSlice?.text || '';
  const coreSummary = String(profile?.immutableCore?.summary || '').trim();
  const coreGuard = coreSummary ? `（注意不违背性格底色「${coreSummary.slice(0, 36)}」）` : '';

  /** @type {Array<{ type: string, label: string, w: number, line: string, primitiveId?: string }>} */
  const pool = [];

  // 优先抽选符合三重场景过滤 + 长期情感门槛的「亲密行为原语」（含逃生舱协议）
  if (liveCfg.intimacyInteractionEnabled !== false) {
    const recentPrimIds = (chatLiveliness?.impulse?.log || [])
      .map((l) => l.primitiveId || '')
      .filter(Boolean)
      .slice(-4);
    const pickedPrim = selectIntimacyPrimitive(profile, moodInfo, sceneContext, {
      rng,
      recentIds: recentPrimIds,
      chatWorldPrimitives: chatLiveliness?.worldPrimitives,
    });
    if (pickedPrim) {
      const affectBoost = (lt.affection + lt.desire + lt.dependence) / 150;
      const baseW = sceneContext.tensionLevel >= 4 ? 2.4 : 1.35 + affectBoost;
      const catName = INTIMACY_CATEGORY_LABELS[pickedPrim.category] || '亲密互动';
      pool.push({
        type: 'intimacy_primitive',
        label: `亲密互动·${catName}`,
        w: downWeight('intimacy_primitive', baseW),
        primitiveId: pickedPrim.id,
        line: formatEscapeHatchPrompt(pickedPrim, profile, sceneContext),
      });
    }
  }

  if (sceneContext.tensionLevel <= 2 && tension < 75) {
    pool.push({
      type: 'topic_interrupt',
      label: IMPULSE_TYPE_LABELS.topic_interrupt,
      w: downWeight('topic_interrupt', 0.9 + (rap.playfulness / 100) * 0.5),
      line: `潜意识冲动（话题打断）：突然不太想顺着刚才那条线一板一眼往下接，顺势岔开半步提起眼前细节或自己冒出的念头${coreGuard}。`,
    });
    pool.push({
      type: 'playful_tease',
      label: IMPULSE_TYPE_LABELS.playful_tease,
      w: downWeight('playful_tease', 0.75 + (rap.playfulness / 100) * 0.9),
      line: `潜意识冲动（情绪小反转）：故意轻轻曲解或调侃对方一句话，假装停顿/微嗔一两秒试探反应，再看对方怎么接${coreGuard}。`,
    });
  }

  if (sceneContext.tensionLevel <= 3) {
    const careDetail =
      timeInfo.period === 'late_night'
        ? '突然留意到夜深了，先顺口关心对方累不累或催着歇会儿'
        : timeInfo.period === 'noon'
          ? '突然顺口问一句吃饭或歇脚的事'
          : '突然留意到对方的神色、语气或小细节，先顺口关心一句再谈正事';
    pool.push({
      type: 'sudden_care',
      label: IMPULSE_TYPE_LABELS.sudden_care,
      w: downWeight('sudden_care', 0.85 + (lt.affection / 100) * 0.6),
      line: `潜意识冲动（突袭关心）：${careDetail}${coreGuard}。`,
    });
  }

  if (sliceText && sceneContext.tensionLevel <= 2 && tension < 70) {
    pool.push({
      type: 'share_slice',
      label: IMPULSE_TYPE_LABELS.share_slice,
      w: downWeight('share_slice', 0.85),
      line: `潜意识冲动（生活切片）：自然带出一句自己刚才的小经历——「${sliceText}」，让对方感觉你有自己的日常流动${coreGuard}。`,
    });
  }

  if (pool.length === 0) {
    return { triggered: false, probability: prob, type: '', label: '', recalledMemory: null, primitiveId: '', promptLine: '' };
  }

  const totalW = pool.reduce((acc, p) => acc + p.w, 0);
  let pickRoll = clamp(rng(), 0, 0.999999, 0.5) * totalW;
  let picked = pool[0];
  for (const item of pool) {
    pickRoll -= item.w;
    if (pickRoll <= 0) {
      picked = item;
      break;
    }
  }

  return {
    triggered: true,
    probability: prob,
    type: picked.type,
    label: picked.label || IMPULSE_TYPE_LABELS[picked.type] || picked.type,
    recalledMemory: null,
    primitiveId: picked.primitiveId || '',
    promptLine: picked.line,
  };
}

/**
 * 按表达模式轮换反模板轻约束：
 * 叙事模式（默认）绝不输出 IM 短句/错别字约束。
 * @param {'narrative' | 'im'} expressionMode
 * @param {number} turnIndex
 * @param {() => number} [rng]
 */
export function buildAntiTemplateConstraint(expressionMode, turnIndex = 0, rng = null) {
  const pool = expressionMode === 'im' ? IM_ANTI_TEMPLATE : NARRATIVE_ANTI_TEMPLATE;
  const idx =
    typeof rng === 'function'
      ? Math.floor(clamp(rng(), 0, 0.9999, 0) * pool.length)
      : Math.abs(Math.floor(turnIndex)) % pool.length;
  return pool[idx] || pool[0];
}

/**
 * 解析主模型输出中的 `<inner_thought>...</inner_thought>` 标签（P2 可选模式）。
 * @param {string} rawText
 */
export function extractInnerThoughtTag(rawText) {
  if (typeof rawText !== 'string' || !rawText) return { found: false, thought: '', visibleText: rawText || '' };
  const match = /<inner_thought>([\s\S]*?)<\/inner_thought>/i.exec(rawText);
  if (!match) return { found: false, thought: '', visibleText: rawText };
  const thought = String(match[1] || '').trim().slice(0, 320);
  const visibleText = rawText.replace(/<inner_thought>[\s\S]*?<\/inner_thought>\s*/gi, '').trim();
  return { found: Boolean(thought), thought, visibleText };
}

/**
 * 生成本轮完整的活人感执行计划（纯函数，返回注入片段 + 更新后的 chatLiveliness 快照）。
 * @param {any} profile
 * @param {any} chatLiveliness
 * @param {any} settings
 * @param {{ rng?: () => number, nowMs?: number, isSwipe?: boolean }} [options={}]
 */
export function buildLivelinessTurnPlan(profile, chatLiveliness, settings, options = {}) {
  const liveCfg = settings?.liveliness || {};
  const chatLive = normalizeChatLiveliness(chatLiveliness, profile?.chatKey || chatLiveliness?.chatKey);
  if (liveCfg.enabled === false) {
    return {
      enabled: false,
      moodInfo: deriveMoodTag(profile),
      addressChoice: { term: '', when: '', line: '' },
      impulse: { triggered: false, probability: 0, type: '', label: '', recalledMemory: null, promptLine: '' },
      timeHint: { text: '', energyOffset: 0, period: 'off' },
      antiTemplateLine: '',
      innerThoughtProtocol: '',
      nextChatLiveliness: chatLive,
    };
  }

  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const nowMs = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nextTurn = options.isSwipe ? Math.max(1, chatLive.turnIndex) : chatLive.turnIndex + 1;

  const cleanRecentText = String(options.recentText || '')
    .replace(/<(?:think|thinking|inner_thought|state|status|details|summary|UpdateVariable|script|style)\b[^>]*>[\s\S]*?<\/(?:think|thinking|inner_thought|state|status|details|summary|UpdateVariable|script|style)>/gi, '\n')
    .replace(/```[\s\S]*?```/g, '\n');
  const moodInfo = deriveMoodTag(profile);
  const sceneContext = detectSceneContext({
    worldText: options.worldText || '',
    recentText: cleanRecentText,
    stateTension: profile?.layer3_adaptations?.state?.tension,
    worldTagOverride: liveCfg.worldTagOverride || 'auto',
    fallbackWorldTag: chatLive?.worldPrimitivesMeta?.worldTag || profile?.localizedPrimitivesMeta?.worldTag || '',
  });
  const addressChoice = selectAddressTerm(profile, moodInfo);
  const timeHint = buildTimeFeelHint(liveCfg.timeSource === 'real' ? 'real' : 'off', nowMs);
  const impulse = rollStochasticImpulse(profile, chatLive, settings, {
    rng,
    nowMs,
    isSwipe: options.isSwipe,
    topic: options.topic, sourceId: options.sourceId,
    moodInfo,
    sceneContext,
    worldText: options.worldText,
    recentText: options.recentText,
  });
  const antiTemplateLine = buildAntiTemplateConstraint(liveCfg.expressionMode === 'im' ? 'im' : 'narrative', nextTurn);
  const innerThoughtProtocol =
    liveCfg.innerThoughtMode === 'model_tag'
      ? '在输出正文前，先用 <inner_thought>...</inner_thought> 写 1~2 句该角色非线性、口语化的真实内心独白，再输出外部回复。'
      : '';

  const nextRecallMin = Math.round(clamp(liveCfg.recallEveryMin, 3, 40, 10));
  const nextRecallMax = Math.round(clamp(liveCfg.recallEveryMax, nextRecallMin, 60, Math.max(nextRecallMin, 16)));
  const span = Math.max(1, nextRecallMax - nextRecallMin + 1);
  const nextRecallTurn =
    impulse.type === 'casual_recall'
      ? nextTurn + nextRecallMin + Math.floor(clamp(rng(), 0, 0.9999, 0.5) * span)
      : chatLive.nextRecallTurn;

  const updatedMemories = chatLive.casualMemories.map((m) =>
    impulse.recalledMemory && m.id === impulse.recalledMemory.id
      ? { ...m, status: m.kind === 'promise' ? 'asked' : m.status, lastRecallTurn: nextTurn, recalledCount: (m.recalledCount || 0) + 1, lastRecalledAt: nowMs }
      : m,
  );

  const nextLog = impulse.triggered
    ? [
        ...chatLive.impulse.log,
        {
          turnIndex: nextTurn,
          characterName: profile?.characterName || '',
          type: impulse.type,
          primitiveId: impulse.primitiveId || '',
          text: impulse.label || impulse.type,
          timestamp: nowMs,
        },
      ].slice(-15)
    : chatLive.impulse.log;

  const nextChatLiveliness = normalizeChatLiveliness(
    {
      ...chatLive,
      turnIndex: nextTurn,
      impulse: {
        lastTurn: impulse.triggered ? nextTurn : chatLive.impulse.lastTurn,
        recentTypes: impulse.triggered
          ? [...chatLive.impulse.recentTypes, impulse.type].slice(-3)
          : chatLive.impulse.recentTypes,
        log: nextLog,
      },
      casualMemories: updatedMemories,
      nextRecallTurn,
    },
    chatLive.chatKey,
  );

  return {
    enabled: true,
    turnIndex: nextTurn,
    sceneContext,
    moodInfo,
    addressChoice,
    impulse,
    timeHint,
    antiTemplateLine,
    innerThoughtProtocol,
    nextChatLiveliness,
  };
}

/**
 * 往聊天级随口记忆库追加一条去重后的非核心记忆。
 */
export function appendCasualMemory(chatLiveliness, text, options = {}) {
  const clean = typeof text === 'string' ? text.trim().slice(0, 160) : '';
  const base = normalizeChatLiveliness(chatLiveliness);
  if (clean.length < 4) return base;
  const dup = base.casualMemories.some(
    (m) => m.text.toLowerCase() === clean.toLowerCase() || m.text.includes(clean.slice(0, 12)),
  );
  if (dup) return base;
  const item = {
    id: createId('cmem'),
    text: clean,
    aboutWhom: typeof options.aboutWhom === 'string' && options.aboutWhom.trim() ? options.aboutWhom.trim() : '用户',
    turnIndex: Math.max(0, Math.floor(clamp(options.turnIndex ?? base.turnIndex, 0, 1000000, 0))),
    createdAt: typeof options.nowMs === 'number' && options.nowMs > 0 ? Math.floor(options.nowMs) : Date.now(),
    salience: round1(clamp(options.salience, 0.1, 1, 0.45)),
    recalledCount: 0,
    lastRecalledAt: null,
  };
  return normalizeChatLiveliness({ ...base, casualMemories: [...base.casualMemories, item].slice(-30) }, base.chatKey);
}
