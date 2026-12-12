import { relationshipRule } from './relationshipRules.js';
import { clamp, round1, SDT_SPECS, VAILLANT_LEVELS } from './schema.js';
import { computeTraitBiases } from './temperamentTrait.js';
import { selectGrossAndVaillant } from './adaptationEngine.js';
import { evaluateFivePContext, recallNarrativeAnchor, summarizeLotsEvidence } from './narrativeLots.js';
import { summarizeLongTermSubstrate } from './affectSyncEngine.js';

function compact(value, limit) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (text.length <= limit) return text;
  if (limit <= 0) return '';
  return `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

function strongestSdt(state, suffix) {
  return Object.keys(SDT_SPECS).filter((key) => key.endsWith(suffix)).reduce((best, key) => (
    best === null || state.sdt[key] > state.sdt[best] ? key : best
  ), null);
}

function baselineStance(profile, traits) {
  const { ipc, schwartz } = profile.layer3_adaptations;
  const action = ipc.agency >= 25 ? '主动定下交谈方向' : ipc.agency <= -25 ? '等待对方表态再行动' : '先观察再开口';
  const affection = profile.longTermAffect.affection;
  const relation = affection >= 75 ? '主动顾及对方，即使不善表达也用行动表明' :
    affection < 10 ? '保留距离' : ipc.communion >= 25 || traits.socialApproach >= 0.3 ? '主动示好' :
    ipc.communion <= -25 || traits.socialApproach <= -0.3 ? '保持距离' : '留给对方回应的余地';
  const value = compact(schwartz.priorityValues?.[0], 24) ||
    (schwartz.opennessVsConservation >= 25 ? '探索变化' : schwartz.opennessVsConservation <= -25 ? '维持秩序' :
      schwartz.transcendenceVsEnhancement >= 25 ? '照顾他人' : schwartz.transcendenceVsEnhancement <= -25 ? '守住自身利益' : '现场承诺');
  const manner = traits.moralRestraint >= 0.3 ? '直说并守住公平' : traits.angerResistance <= -0.3 ? '容易顶回去' :
    traits.planningDiscipline >= 0.3 ? '按次序推进' : traits.emotionalSensitivity >= 0.3 ? '留心关系变化' :
      traits.cognitiveOpenness >= 0.3 ? '尝试新的说法' : '用具体动作回应';
  return `${action}，${relation}；${manner}，优先顾及${value}`;
}

function directorDetails(profile, options) {
  const { state, schemas, capsRules } = profile.layer3_adaptations;
  const report = options.lastStepReport;
  const cues = options.cues ?? [];
  const recentText = options.recentText ?? '';
  const activeSchema = schemas.reduce((best, schema) => (
    schema.activation > 15 && (!best || schema.activation > best.activation) ? schema : best
  ), null);
  const triggeredCaps = (report?.capsReport?.triggeredRules?.length ? report.capsReport.triggeredRules : capsRules.filter((rule) => rule.active))
    .filter((rule) => rule.thenBehaviorText)
    .reduce((best, rule) => (!best || (rule.score ?? rule.weight) > (best.score ?? best.weight) ? rule : best), null);
  const coping = report?.copingReport ?? selectGrossAndVaillant(profile, state.tension, cues);
  const copingSummary = [coping.grossStage && `${coping.grossLabel?.split('（')[0] || coping.grossStage}（${coping.expressionEffect}）`,
    coping.vaillantMechanism && `${VAILLANT_LEVELS[coping.vaillantLevel]?.split('（')[0] ?? '防御'}·${compact(coping.vaillantMechanism, 36)}`].filter(Boolean).join('；');
  const { topBlindspot } = report?.lotsSummary ?? summarizeLotsEvidence(profile);
  const narrative = profile.layer4_narrative;
  const anchor = report?.narrativeAnchor ?? recallNarrativeAnchor(profile, cues, recentText);
  const tone = anchor?.sequenceTone ?? narrative.sequenceTone;
  const toneHint = tone === 'redemption' ? '让旧痛转为眼下的一点选择' : tone === 'contamination' ? '让眼前的好意沾上一点旧疑虑' : '';
  const sceneHint = anchor && compact(anchor.scene.title || anchor.scene.narrativeText, 44);
  const theme = { agency: '守住选择权', communion: '试探关系能否承受真话', dual: '在自主与联结之间作选择' }[anchor?.themeFocus];
  const narrativeHint = sceneHint || toneHint ? [sceneHint && `借「${sceneHint}」的余韵`, toneHint, theme,
    anchor && compact(anchor.autobiographicalReasoning, 52), '只从措辞或动作带出'].filter(Boolean).join('，') : '';
  const { presenting, precipitating, perpetuating, protective } = evaluateFivePContext(profile, cues, recentText);
  const brake = round1(clamp(report?.temperamentReport?.brakeCapacity ?? profile.layer1_temperament.effortfulControl, 0, 100, 50));
  const extreme = state.tension >= 80 || state.valence <= -70;
  const traits = report?.traitBiases ?? computeTraitBiases(profile);
  const stance = triggeredCaps ? compact(triggeredCaps.thenBehaviorText, 92) : baselineStance(profile, traits);
  const rst = report?.temperamentReport;
  const strongestChannel = rst && [['BAS 奖赏趋近', rst.basAct], ['FFFS 威胁回避', rst.fffsAct], ['BIS 冲突警觉', rst.bisAct]]
    .reduce((best, item) => item[1] > best[1] ? item : best);
  const dominantLabel = strongestChannel?.[1] > 0 ? strongestChannel[0] :
    extreme ? '强烈紧绷' : state.tension >= 50 ? '警觉' : state.valence >= 20 ? '积极' : state.valence <= -20 ? '低落' : '平稳';
  const sat = strongestSdt(state, 'Sat');
  const frust = strongestSdt(state, 'Frust');
  const summaryBadge = `${dominantLabel} · 张力 ${state.tension}`;
  const current = `当下激活：效价${state.valence}，唤醒${state.arousal}，精力${state.energy}，张力${state.tension}；${SDT_SPECS[frust].label}${state.sdt[frust]}、${SDT_SPECS[sat].label}${state.sdt[sat]}${activeSchema ? `；图式「${compact(activeSchema.schemaType, 28)}」${activeSchema.activation}` : ''}；${strongestChannel?.[1] > 0 ? `${strongestChannel[0]}${strongestChannel[1]}` : 'rRST 无显著激活'}。`;
  const blindspot = Math.abs(topBlindspot?.deltaSO ?? 0) >= 20 ?
    `内外反差：「${compact(topBlindspot.construct, 32)}」自评${topBlindspot.selfScore}、旁观${topBlindspot.otherScore}；${compact(topBlindspot.maskNote, 80)}` : '';
  const primary = extreme ? `先拉开距离、缩短回应；缓过来后再${stance}` : stance;
  const traitNote = compact(profile.layer2_traits.traitExpressionNotes, 56);
  const coreSummary = compact(profile.immutableCore?.summary, 480);
  const imp = profile.layer3_adaptations.implicitMotives || {};
  const motiveGap = compact(imp.explicitVsImplicitGap, 56);
  const topMotive = [
    { key: '成就追求', val: Number(imp.nAch) || 0 },
    { key: '掌控/影响力', val: Number(imp.nPow) || 0 },
    { key: '亲密归属', val: Number(imp.nAff) || 0 },
  ].sort((a, b) => b.val - a.val)[0];
  const motiveDrive = topMotive && topMotive.val >= 70 ? `内隐动机偏重${topMotive.key}(${Math.round(topMotive.val)})` : '';
  const att = profile.layer3_adaptations.attachment || {};
  const attHint =
    (Number(att.anxiety) || 0) >= 65 && (Number(att.avoidance) || 0) >= 65
      ? '恐惧型依恋（既怕被抛弃又抗拒过度贴近）'
      : (Number(att.anxiety) || 0) >= 65
        ? `依恋焦虑偏高(${Math.round(att.anxiety)}，怕被冷落、易暗中试探安全感)`
        : (Number(att.avoidance) || 0) >= 65
          ? `依恋回避偏高(${Math.round(att.avoidance)}，靠得太近时本能抽离设防)`
          : '';
  const ecology = profile.layer5_ecology5p.ecology || {};
  const microEco = compact(ecology.microsystem, 44);
  const boundary = ['努力控制' + brake, extreme ? '张力过高时先止损，暂缓复杂解释或重大承诺' : '通过语气和动作表现心理变化',
    attHint,
    motiveDrive,
    profile.layer1_temperament.stimulusNotes && '刺激反应「' + compact(profile.layer1_temperament.stimulusNotes, 44) + '」',
    traitNote && `表达底色「${traitNote}」`,
    motiveGap && `表里动机「${motiveGap}」`,
    presenting && `当前处境「${compact(presenting, 60)}」`,
    precipitating?.[0] && `触发压力「${compact(precipitating[0], 48)}」`,
    perpetuating?.[0] && `惯性循环「${compact(perpetuating[0], 48)}」`,
    !presenting && microEco && `所处环境「${microEco}」`,
    protective[0] && `可借力「${compact(protective[0], 60)}」`].filter(Boolean).join('；');

  // 结合当前五层数值自动推演「内心想法」与「接下来行为表现」（若用户或本轮 AI 已写入则优先展示）
  const moodDesc =
    state.tension >= 75
      ? '心里绷得很紧，生怕局势失控'
      : state.valence <= -45
        ? '心头沉闷发堵，带着挥之不去的委屈或烦躁'
        : state.valence >= 45
          ? '心情轻快舒展，对眼前的互动抱有好感与期待'
          : state.arousal >= 70
            ? '神经高度警觉，注意力全被眼前这件事牵动'
            : state.energy <= 30
              ? '精力有些透支，只想省些力气慢慢应对'
              : '内心大体平稳，一边观察一边权衡分寸';
  const frustNote =
    state.sdt[frust] >= 55
      ? `眼下最在意的是${SDT_SPECS[frust].label}（${Math.round(state.sdt[frust])}）`
      : state.sdt[sat] >= 65
        ? `${SDT_SPECS[sat].label}让人多了几分底气`
        : '';
  const schemaThought = activeSchema
    ? `脑海里隐约冒出「${compact(activeSchema.coreBeliefText || activeSchema.schemaType, 42)}」的念头`
    : '';
  const rule = relationshipRule(profile);
  const autoThought = [
    rule.thought,
    moodDesc,
    frustNote,
    schemaThought,
    coreSummary ? `无论如何都守住自己「${compact(coreSummary, 48)}」的底线` : '',
  ]
    .filter(Boolean)
    .join('；') + '。';

  const autoBehavior = [
    rule.behavior,
    primary,
    copingSummary ? `同时以${copingSummary}的方式外显` : '',
    extreme ? '话语偏短且留有戒备余地' : '通过自然语气与细节动作表现出来',
  ]
    .filter(Boolean)
    .join('，') + '。';

  const proj = profile.liveProjection || {};
  // Stored local text can predate a card refresh. Compile it from the current state.
  const external = proj.manualOverride || proj.source === 'ai' || proj.source === 'manual';
  const effectiveThought = external ? compact(proj.innerThought, 160) : compact([moodDesc, frustNote, schemaThought].filter(Boolean).join('，'), 140);
  const effectiveBehavior = external ? compact(proj.nextBehavior, 160) : '';

  return {
    summaryBadge, dominantLabel, activeSchema, topBlindspot: topBlindspot ?? null, triggeredCaps, copingSummary,
    rule, coreSummary, current, blindspot, primary, narrativeHint, boundary,
    autoThought: compact(autoThought, 260),
    autoBehavior: compact(autoBehavior, 260),
    effectiveThought,
    effectiveBehavior,
  };
}

/**
 * 结合当前五层数值实时推演「此时人物内心想法」与「接下来行为表现」（纯函数，供每轮演化与手动调参后调用）。
 */
export function synthesizeLiveProjection(profile, options = {}) {
  const details = directorDetails(profile, options);
  return {
    innerThought: details.autoThought,
    nextBehavior: details.autoBehavior,
    summaryBadge: details.summaryBadge,
  };
}

function summarizeSocialNetwork(profile, recentText = '') {
  const list = Array.isArray(profile?.layer5_ecology5p?.socialNetwork)
    ? profile.layer5_ecology5p.socialNetwork
    : [];
  if (list.length === 0) return '';
  const ref = String(recentText || '');
  const ranked = list
    .map((r) => {
      const mentioned = ref && r.targetName && ref.includes(r.targetName) ? 100 : 0;
      const salience = mentioned + (Number(r.closeness) || 0) * 0.6 + (Number(r.tension) || 0) * 0.7;
      return { r, salience };
    })
    .sort((a, b) => b.salience - a.salience)
    .slice(0, 4)
    .map(({ r }) => {
      const prefix = r.roleLabel ? `${r.roleLabel}·${r.targetName}` : r.targetName;
      const pwr =
        r.powerBalance <= -35 ? '/对方强势' : r.powerBalance >= 35 ? '/我方主导' : '';
      const att = r.attitude ? `，${compact(r.attitude, 26)}` : '';
      return `${prefix}（亲近${Math.round(r.closeness)}/张力${Math.round(r.tension)}${pwr}${att}）`;
    });
  return ranked.length > 0 ? `微系统社会关系网：${ranked.join('；')}。` : '';
}

function compilePrompt(profile, options, details) {
  const budget = Math.floor(clamp(options.maxChars, 0, Number.MAX_SAFE_INTEGER, 1350));
  const label = '条件反应与防御：';
  const header = `[心象图谱·五层心理导演 — ${compact(profile.characterName, 80) || '未命名角色'}]`;
  // Reserve the action even at the two-person minimum of 199 characters each.
  const reserve = budget >= 190 ? details.rule.short.length + 2 : 0;
  const primary = label + compact(details.primary, Math.max(20, budget - reserve - header.length - label.length - 2)) + '。';
  if (header.length + 1 + primary.length > budget) {
    const roomForHeader = budget - primary.length - 1;
    if (roomForHeader >= 6) return `${compact(header.slice(0, -1), roomForHeader - 1)}]\n${primary}`;
    if (budget > header.length + 3) return `${header}\n${compact(details.primary, budget - header.length - 1)}`;
    if (budget > 9) {
      const name = compact(profile.characterName, Math.min(12, Math.floor((budget - 4) / 3))) || '角色';
      return `[${name}]\n${compact(details.primary, budget - name.length - 3)}`;
    }
    return compact(details.primary, budget);
  }
  let remaining = budget - header.length - 1 - primary.length;
  const fit = (line) => {
    if (!line || line.length + 1 > remaining) return '';
    remaining -= line.length + 1;
    return line;
  };

  const livePlan = options.livelinessPlan && options.livelinessPlan.enabled !== false ? options.livelinessPlan : null;
  const moodAddrText = livePlan
    ? [
        livePlan.moodInfo?.label && `当下气场：${livePlan.moodInfo.label}`,
        livePlan.addressChoice?.line || '',
      ]
        .filter(Boolean)
        .join('；')
    : '';

  const recall = livePlan?.impulse?.recalledMemory ? livePlan.impulse.promptLine : '';
  const recallLine = recall && remaining >= details.rule.short.length + recall.length + 2 ? fit(recall) : '';
  const ruleLine = fit(details.rule.full) || fit(details.rule.short) || fit(details.rule.lead);
  const coreAnchor = details.coreSummary && remaining >= 29
    ? fit('核心性格底色（不可违背）：' + compact(details.coreSummary, Math.min(220, remaining - 16)) + '。') : '';
  const impulseLine = recallLine || fit(!recall && livePlan?.impulse?.triggered && remaining > 48
    ? compact(livePlan.impulse.promptLine, remaining - 1) : '');
  const longTermLine = fit(summarizeLongTermSubstrate(profile));
  const moodAddrLine = fit(moodAddrText ? `${moodAddrText}。` : '');
  const innerLine = fit(details.effectiveThought && `此时内心想法：${details.effectiveThought}`);
  const nextLine = fit(details.effectiveBehavior && `接下来行为表现：${details.effectiveBehavior}`);
  const thoughtProtocol = fit(livePlan?.innerThoughtProtocol || '');
  const timeLine = fit(livePlan?.timeHint?.text ? `${livePlan.timeHint.text}。` : '');
  const current = fit(details.current);
  const blindspot = fit(details.blindspot);
  const coping = details.copingSummary && fit(`调节与防御：${details.copingSummary}。`);
  const antiTemplate = fit(livePlan?.antiTemplateLine ? `表达自然度：${livePlan.antiTemplateLine}` : '');
  const narrative = fit(details.narrativeHint && `叙事暗线：${details.narrativeHint}。`);
  const socialNetLine = fit(summarizeSocialNetwork(profile, options.recentText));
  const boundary = fit(`生态与表现边界：${details.boundary}。`);
  // A long ecology note must never displace the higher-priority guidance.
  const environment = Object.entries({ mesosystem: '人际环境', exosystem: '外部影响', macrosystem: '文化', chronosystem: '时代' })
    .map(([key, label]) => profile.layer5_ecology5p.ecology[key] && label + '「' + compact(profile.layer5_ecology5p.ecology[key], 38) + '」')
    .filter(Boolean).join('，');
  const ecologyLine = fit(environment && '背景线索：' + environment + '。');
  const action = coping ? `${primary}${coping.slice('调节与防御：'.length)}` : primary;

  return [
    header,
    ruleLine,
    coreAnchor,
    longTermLine,
    impulseLine,
    moodAddrLine,
    innerLine,
    nextLine,
    thoughtProtocol,
    timeLine,
    current,
    blindspot,
    action,
    antiTemplate,
    narrative,
    socialNetLine,
    boundary,
    ecologyLine,
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildDirectorPrompt(profile, options = {}) {
  return compilePrompt(profile, options, directorDetails(profile, options));
}

export function buildLivePreview(profile, options = {}) {
  const details = directorDetails(profile, options);
  const { summaryBadge, dominantLabel, activeSchema, topBlindspot, triggeredCaps, copingSummary } = details;
  return {
    summaryBadge, dominantLabel, activeSchema, topBlindspot, triggeredCaps, copingSummary,
    previewLines: [details.rule.short, details.current, details.blindspot, details.primary, copingSummary, details.narrativeHint, details.boundary].filter(Boolean),
    promptPreview: compilePrompt(profile, options, details),
  };
}
