import {
  clamp, round1, GROSS_STAGES, GROSS_STAGE_KEYS, VAILLANT_LEVEL_KEYS,
  LIVE_STATE_SPECS, SDT_SPECS, normalizeLots, normalizeHistoryEntry, normalizeRapport, normalizeLongTermAffect,
} from './schema.js';
import { computeTraitBiases, evaluateTemperamentResponse, strongestCueIntensity } from './temperamentTrait.js';
import { evaluateFivePContext, matchCueStrength, recallNarrativeAnchor, summarizeLotsEvidence } from './narrativeLots.js';
import { evolveAutonomousLongTermAffect } from './affectSyncEngine.js';

export function evaluateCapsRules(profile, cues, currentTurn, summary = '') {
  const { state, schemas = [], capsRules = [] } = profile.layer3_adaptations;
  const frustration = Math.max(...Object.keys(SDT_SPECS).filter((key) => key.endsWith('Frust')).map(
    (key) => clamp(state?.sdt?.[key], 5, 95, 15),
  ));
  const schemaActivation = Math.max(0, ...schemas.map((schema) => clamp(schema.activation, 0, 100)));
  const drive = clamp((0.5 * clamp(state?.tension, 0, 100, 18) + 0.3 * frustration + 0.2 * schemaActivation) / 100, 0, 1);
  const turn = Math.floor(clamp(currentTurn, 0, 1000000, 0));
  const triggeredRules = [];
  const updatedRules = capsRules.map((rule) => {
    const match = Math.max(
      matchCueStrength(cues, [...(rule.cueTags ?? []), rule.ifCueText]),
      matchCueStrength([], [rule.ifCueText], summary),
    );
    const score = round1(clamp(match * (0.7 * clamp(rule.weight, 0, 100, 60) / 100 + 0.3 * drive) * 100, 0, 100));
    const on = clamp(rule.threshold, 10, 95, 60);
    const off = Math.max(20, on - 15);
    const cooldown = clamp(rule.cooldownTurns, 0, 10, 2);
    const last = clamp(rule.lastTriggeredTurn, -100, 1000000, -10);
    const triggered = !rule.active && score >= on && turn - last > cooldown;
    const updated = { ...rule, active: rule.active ? score >= off : triggered, lastTriggeredTurn: triggered ? turn : last };
    if (triggered) triggeredRules.push({ ...updated, score });
    return updated;
  });
  return { triggeredRules, updatedRules };
}

const GROSS_EXPRESSION = {
  situation_selection: '主动靠近或避开引发情绪的场合',
  situation_modification: '调整话题或现场局势',
  attentional_deployment: '把注意力移向可承受的细节',
  cognitive_reappraisal: '重新理解对方的意图，再作回应',
  response_suppression: '压住表情与语气，留一点动作泄露情绪',
};

export function selectGrossAndVaillant(profile, stressLevel, cues = []) {
  const { grossRegulation = {}, vaillantDefenses = {} } = profile.layer3_adaptations;
  const stress = clamp(stressLevel, 0, 100, 0);
  const control = clamp(profile.layer1_temperament?.effortfulControl, 0, 100, 50);
  const hasCue = cues.some((cue) => cue?.type && clamp(cue.intensity, 0, 1, 1) > 0);
  let grossStage = null;
  let bestScore = -Infinity;
  if (stress >= 25 || hasCue) {
    for (const stage of GROSS_STAGE_KEYS) {
      const preferred = stage === grossRegulation.preferredStage ? 15 : 0;
      const reappraisal = stage === 'cognitive_reappraisal' ? (control - 50) * 0.35 - Math.max(0, stress - 70) * 0.4 : 0;
      const suppression = stage === 'response_suppression' ? Math.max(0, stress - 55) * 0.3 : 0;
      const score = clamp(grossRegulation.stageWeights?.[stage], 0, 100, 45) + preferred + reappraisal + suppression;
      if (score > bestScore) {
        grossStage = stage;
        bestScore = score;
      }
    }
  }
  const mechanism = vaillantDefenses.mechanisms?.find((item) => typeof item === 'string' && item.trim());
  const useDefense = mechanism && VAILLANT_LEVEL_KEYS.includes(vaillantDefenses.primaryLevel) &&
    (stress >= 65 || (stress >= 40 && matchCueStrength(cues, [vaillantDefenses.triggerNote]) > 0));
  return {
    grossStage,
    grossLabel: grossStage ? GROSS_STAGES[grossStage] : null,
    vaillantLevel: useDefense ? vaillantDefenses.primaryLevel : null,
    vaillantMechanism: useDefense ? mechanism : null,
    expressionEffect: grossStage ? GROSS_EXPRESSION[grossStage] : '',
  };
}

const SDT_CUES = {
  autonomySat: ['autonomy_support'],
  autonomyFrust: ['autonomy_thwart', 'intrusion'],
  competenceSat: ['competence_support'],
  competenceFrust: ['competence_thwart', 'public_criticism'],
  relatednessSat: ['relatedness_support', 'sincere_repair'],
  relatednessFrust: ['relatedness_thwart', 'rejection'],
};

function boundedStep(previous, target, spec, rate) {
  const current = clamp(previous, spec.min, spec.max, spec.defaultVal);
  const boundedTarget = clamp(target, spec.min, spec.max, spec.defaultVal);
  return round1(clamp(current + clamp((boundedTarget - current) * rate, -15, 15), spec.min, spec.max));
}

export function stepPsycheTurn(profile, event = {}, options = {}) {
  const eventId = typeof event.eventId === 'string' ? event.eventId.trim().slice(0, 80) : '';
  if (options.skipIfDuplicateEvent !== false && eventId && profile.meta.lastEventId === eventId) {
    return { profile, skippedDuplicate: true };
  }
  const manual = options.source === 'manual';
  if (!manual && profile.manualLocks?.characterLocked === true) return { profile, locked: true, skippedDuplicate: false };
  const locks = manual ? new Set() : new Set(profile.manualLocks?.lockedPaths);
  const isLocked = (path) => locks.has(path) || locks.has(`layer3_adaptations.${path}`);
  const cues = (Array.isArray(event.cues) ? event.cues : []).filter((cue) => cue?.type && clamp(cue.intensity, 0, 1, 1) > 0);
  const adaptations = profile.layer3_adaptations;
  const { state, attachment } = adaptations;
  const ecology = profile.layer5_ecology5p ?? {};
  const currentTurn = Math.floor(clamp(profile.meta.turnCount + 1, 0, 1000000));
  const temperamentReport = evaluateTemperamentResponse(profile, cues);
  const traitBiases = computeTraitBiases(profile);
  const fiveP = evaluateFivePContext(profile, cues, event.summary);

  const lt = normalizeLongTermAffect(profile.longTermAffect, profile.rapport);
  const socialThreat = strongestCueIntensity(cues, ['rejection', 'intrusion', 'relatedness_thwart']);
  const thwart = strongestCueIntensity(cues, ['autonomy_thwart', 'competence_thwart', 'relatedness_thwart']);
  const support = strongestCueIntensity(cues, ['autonomy_support', 'competence_support', 'relatedness_support', 'sincere_repair']);

  // 长期情感底色向下调制短期反应：
  // 高好感+高依赖会放大被冷落时的刺痛，也会加速安抚后的修复；高欲望微抬唤醒基底；高信任缓和戒备
  const depThreatBoost = socialThreat * ((lt.dependence + lt.affection) / 200) * 10;
  const trustBuffer = (lt.trust / 100) * 0.12;
  const repairBoost = support * ((lt.affection + lt.dependence) / 200) * 12;

  const attachmentDrive = socialThreat * (0.18 * clamp(attachment.anxiety, 0, 100, 40) + 0.12 * clamp(attachment.avoidance, 0, 100, 40)) + depThreatBoost;
  const friction = clamp(ecology.sceneFriction, 0, 100, 20) / 100;
  const availableSupport = clamp(ecology.availableSupport, 0, 100, 50) / 100;
  const pressure = Math.max(temperamentReport.negativeGain, thwart * 65) + attachmentDrive;
  const stress = clamp(Math.max(state.tension, pressure), 0, 100, 18);
  const copingReport = selectGrossAndVaillant(profile, stress, cues);
  const reappraisal = copingReport.grossStage === 'cognitive_reappraisal' ? 0.78 : 1;
  const negative = clamp(pressure * (1 + 0.35 * friction - 0.25 * availableSupport - trustBuffer) * reappraisal, 0, 100);
  const positive = clamp(Math.max(temperamentReport.positiveGain, support * 65) + repairBoost, 0, 100);
  const netDrive = positive - negative;
  const desireArousalLift = (lt.desire / 100) * 8;
  const targets = {
    valence: netDrive,
    arousal: LIVE_STATE_SPECS.arousal.defaultVal + desireArousalLift + Math.max(negative * 0.7, positive * 0.45),
    energy: LIVE_STATE_SPECS.energy.defaultVal + positive * 0.2 - negative * 0.55,
    tension: LIVE_STATE_SPECS.tension.defaultVal + negative * 0.9 - positive * 0.2,
  };
  const rate = cues.length ? 0.38 : 0.23 + fiveP.supportBoost;
  const nextState = { ...state, sdt: { ...state.sdt } };
  for (const [key, spec] of Object.entries(LIVE_STATE_SPECS)) {
    if (!isLocked('state') && !isLocked(`state.${key}`)) nextState[key] = boundedStep(state[key], targets[key], spec, rate);
  }
  for (const [key, spec] of Object.entries(SDT_SPECS)) {
    if (isLocked('state') || isLocked('state.sdt') || isLocked(`state.sdt.${key}`)) continue;
    const intensity = strongestCueIntensity(cues, SDT_CUES[key]);
    const current = state.sdt[key];
    const target = intensity > 0 ? current + intensity * (spec.max - current) : cues.length ? current : spec.defaultVal;
    nextState.sdt[key] = boundedStep(current, target, spec, rate);
  }

  const schemas = adaptations.schemas.map((schema, index) => {
    const path = `schemas.${index}`;
    if (isLocked('schemas') || isLocked(path) || isLocked(`${path}.activation`)) return schema;
    const intensity = matchCueStrength(cues, schema.cueTags);
    const target = intensity > 0 ? 100 : 0;
    const activation = boundedStep(schema.activation, target, { min: 0, max: 100, defaultVal: 15 }, intensity > 0 ? 0.38 * intensity : 0.18);
    return { ...schema, activation };
  });

  // 适应机制慢变量情景漂移：每个角色按自身气质/特质与本轮专属情景线索独立微调（单轮严格限幅防跳变）
  const drift = event?.adaptationDrift && typeof event.adaptationDrift === 'object' ? event.adaptationDrift : {};
  const rej = strongestCueIntensity(cues, ['rejection', 'relatedness_thwart', 'public_criticism']);
  const intr = strongestCueIntensity(cues, ['intrusion', 'autonomy_thwart', 'direct_threat']);
  const rep = strongestCueIntensity(cues, ['sincere_repair', 'relatedness_support']);
  const autSup = strongestCueIntensity(cues, ['autonomy_support', 'competence_support', 'reward']);
  const compThw = strongestCueIntensity(cues, ['competence_thwart', 'direct_threat', 'public_criticism']);

  const sensGain = 0.75 + 0.5 * (clamp(profile.layer2_traits?.hexaco?.emotionality, 0, 100, 50) / 100);
  const fffsGain = 0.75 + 0.5 * (clamp(profile.layer1_temperament?.fffs, 0, 100, 50) / 100);
  const basGain = 0.75 + 0.5 * (clamp(profile.layer1_temperament?.bas, 0, 100, 50) / 100);
  const agrGain = 0.75 + 0.5 * (clamp(profile.layer2_traits?.hexaco?.agreeableness, 0, 100, 50) / 100);

  const calcAnxDelta = clamp(
    (rej * 2.2 * sensGain - rep * 1.8 * agrGain) + clamp(drift.anxietyDelta, -2.5, 2.5, 0),
    -2.5,
    2.5,
    0,
  );
  const calcAvdDelta = clamp(
    ((intr * 2.0 + rej * 1.0) * fffsGain - (rep * 1.4 + autSup * 1.0) * agrGain) + clamp(drift.avoidanceDelta, -2.5, 2.5, 0),
    -2.5,
    2.5,
    0,
  );
  // 高被掌控度在高压下压低反抗主导冲动
  const subDamp = lt.submission >= 55 && (intr > 0 || compThw > 0) ? -((lt.submission - 50) / 50) * 1.2 : 0;
  const calcAgencyDelta = clamp(
    (autSup * 2.4 * basGain - compThw * 2.4 * fffsGain + subDamp) + clamp(drift.agencyDelta, -3, 3, 0),
    -3,
    3,
    0,
  );
  const calcCommDelta = clamp(
    (rep * 2.5 * agrGain - (rej * 2.2 + intr * 1.6) * (1.5 - agrGain * 0.5)) + clamp(drift.communionDelta, -3, 3, 0),
    -3,
    3,
    0,
  );

  const nextAttachment = {
    anxiety: isLocked('attachment') || isLocked('attachment.anxiety')
      ? attachment.anxiety
      : round1(clamp(attachment.anxiety + calcAnxDelta, 0, 100, 40)),
    avoidance: isLocked('attachment') || isLocked('attachment.avoidance')
      ? attachment.avoidance
      : round1(clamp(attachment.avoidance + calcAvdDelta, 0, 100, 40)),
  };
  const nextIpc = {
    agency: isLocked('ipc') || isLocked('ipc.agency')
      ? adaptations.ipc.agency
      : round1(clamp(adaptations.ipc.agency + calcAgencyDelta, -100, 100, 0)),
    communion: isLocked('ipc') || isLocked('ipc.communion')
      ? adaptations.ipc.communion
      : round1(clamp(adaptations.ipc.communion + calcCommDelta, -100, 100, 0)),
  };

  const curRapport = normalizeRapport(profile.rapport);
  const rapDrift = event?.rapportDelta && typeof event.rapportDelta === 'object' ? event.rapportDelta : {};
  const playDelta = clamp(
    (autSup * 4.5 + rep * 3.0 - rej * 5.0 - intr * 4.0) + clamp(rapDrift.playfulnessDelta, -8, 8, 0),
    -8,
    8,
    0,
  );
  // Rapport and long-term affect share two axes. Prefer explicit long-term updates
  // and accept older evaluators that only return rapportDelta, without double-counting.
  const driftLong = { ...event?.longTermDelta };
  if (driftLong.affectionDelta == null) driftLong.affectionDelta = rapDrift.intimacyDelta;
  if (driftLong.dependenceDelta == null) driftLong.dependenceDelta = rapDrift.dependenceDelta;
  const nextLongTerm = evolveAutonomousLongTermAffect(profile, cues, driftLong, locks);

  const nextRapport = {
    ...curRapport,
    intimacy: isLocked('rapport') || isLocked('rapport.intimacy')
      ? curRapport.intimacy
      : nextLongTerm.affection,
    playfulness: isLocked('rapport') || isLocked('rapport.playfulness')
      ? curRapport.playfulness
      : round1(clamp(curRapport.playfulness + playDelta, 0, 100, 40)),
    dependence: isLocked('rapport') || isLocked('rapport.dependence')
      ? curRapport.dependence
      : nextLongTerm.dependence,
  };

  const stagedProfile = {
    ...profile,
    rapport: nextRapport,
    longTermAffect: nextLongTerm,
    layer3_adaptations: { ...adaptations, state: nextState, attachment: nextAttachment, ipc: nextIpc, schemas },
  };
  const capsReport = evaluateCapsRules(stagedProfile, cues, currentTurn, event.summary);
  const narrativeAnchor = recallNarrativeAnchor(profile, cues, event.summary);
  const now = Math.floor(clamp(options.now, 1, Number.MAX_SAFE_INTEGER, profile.meta.updatedAt + 1));
  const source = options.source === 'ai' || manual ? options.source : 'local';
  const suppliedRecords = Array.isArray(event.lotsRecords) ? event.lotsRecords : [];
  const newRecords = suppliedRecords.filter((record) => ['L', 'O', 'S', 'T'].includes(record?.source)).map((record, index) => ({
    ...record,
    id: typeof record.id === 'string' && record.id.trim() ? record.id : `lots_${currentTurn}_${index}`,
    score: Number.isFinite(record.score) ? record.score : null,
    eventId: record.eventId || eventId,
  }));
  const { records } = normalizeLots({ records: [...profile.lots.records, ...newRecords] }, now);
  const lotsSummary = summarizeLotsEvidence({ lots: { records } });
  const historyEntry = normalizeHistoryEntry({
    id: `hist_${currentTurn}`,
    eventId,
    timestamp: now,
    source,
    summary: event.summary,
    cues: cues.map((cue) => cue.type),
    triggeredCaps: capsReport.triggeredRules.map((rule) => rule.id),
    defenseUsed: copingReport.vaillantMechanism,
  }, now);
  const nextProfile = {
    ...stagedProfile,
    layer3_adaptations: { ...stagedProfile.layer3_adaptations, capsRules: capsReport.updatedRules },
    lots: { records, discrepancies: lotsSummary.discrepancies.slice(0, 12) },
    history: [...profile.history, historyEntry].slice(-30),
    meta: { ...profile.meta, updatedAt: Math.max(profile.meta.updatedAt, now), turnCount: currentTurn, lastEventId: eventId },
  };
  return { profile: nextProfile, temperamentReport, traitBiases, capsReport, copingReport, narrativeAnchor, lotsSummary, skippedDuplicate: false };
}
