/** @fileoverview Bounded affect transitions and circadian inhibition. */

import {
  AFFECT_KEYS, AFFECT_SPECS, clamp, deriveRelationshipStage, normalizeHistoryEntry, round1,
} from './schema.js';

/** @typedef {ReturnType<typeof import('./schema.js').createDefaultCharacterState>} CharacterPulseState */
/** @typedef {'extreme_low'|'low'|'normal'|'elevated'|'extreme_high'} AffectZone */
/** @typedef {'ai'|'local'|'manual'|'time'|'bootstrap'} AffectSource */
/** @typedef {{now?: number, sensitivity?: number, source?: AffectSource, reason?: string, isSincereComfort?: boolean, isReunionRelease?: boolean}} TurnOptions */

/** @type {Readonly<Record<string, number>>} */
export const PER_TURN_CAPS = Object.freeze({
  valence: 18, arousal: 20, energy: 15, longing: 35, intimacy: 3.5, trust: 12,
  jealousy: 16, anger: 20, grievance: 15, shame: 22, vulnerability: 16,
});

const ZONE_LABELS = Object.freeze({
  extreme_low: '🔥 极端低谷', low: '收敛', normal: '常态', elevated: '外溢', extreme_high: '🔥 极端爆发',
});
const HOUR_MS = 3_600_000;

/**
 * Classify a mood or relationship score on its own scale.
 * @param {string} key
 * @param {number} value
 * @returns {AffectZone}
 */
export function getAffectZone(key, value) {
  if (key === 'valence') {
    if (value <= -72) return 'extreme_low';
    if (value < -28) return 'low';
    if (value <= 34) return 'normal';
    return value < 75 ? 'elevated' : 'extreme_high';
  }
  if (key === 'trust' || key === 'energy') {
    if (value <= 14) return 'extreme_low';
    if (value < 35) return 'low';
  } else if (value < (key === 'intimacy' || key === 'inhibition' ? 25 : 18)) {
    return 'low';
  }
  if (value < 65) return 'normal';
  return value < 85 ? 'elevated' : 'extreme_high';
}

/** @param {AffectZone} zone @returns {string} */
export function getZoneLabel(zone) {
  return ZONE_LABELS[zone];
}

/**
 * Check a local clock hour against a start-inclusive, end-exclusive sleep interval.
 * The adjacent hours on either side are twilight. Equal endpoints disable the interval.
 * @param {number} hour
 * @param {{lateNightStartHour?: number, lateNightEndHour?: number}} [sleepSchedule]
 * @returns {{isLateNight: boolean, isTwilight: boolean, windowLabel: string}}
 */
export function isHourInLateNight(hour, sleepSchedule = {}) {
  const start = Math.round(clamp(sleepSchedule.lateNightStartHour, 0, 23, 23));
  const end = Math.round(clamp(sleepSchedule.lateNightEndHour, 0, 23, 5));
  const duration = (end - start + 24) % 24;
  const offset = ((hour - start) % 24 + 24) % 24;
  const isLateNight = offset < duration;
  const isTwilight = duration > 0 && !isLateNight && (offset >= 23 || offset < duration + 1);
  const windowLabel = `${String(start).padStart(2, '0')}:00–${String(end).padStart(2, '0')}:00`;
  return { isLateNight, isTwilight, windowLabel };
}

/**
 * Evaluate the individual forces on expressive inhibition, even when it is locked.
 * @param {CharacterPulseState} state
 * @param {Date|number|string} [currentDate]
 * @returns {{inhibition: number, isLateNight: boolean, hour: number, sleepWindow: string, breakdown: {baseGuard: number, circadianDiscount: number, fatigueDiscount: number, vulnerabilityDiscount: number, arousalDiscount: number, angerBreakDiscount: number, shameBoost: number, isOverridden: boolean}}}
 */
/** @param {CharacterPulseState} state @returns {{allLocked: boolean, keys: Set<string>}} */
function getManualLockInfo(state) {
  const locks = state?.manualLocks;
  if (!locks) return { allLocked: false, keys: new Set() };
  return {
    allLocked: locks.characterLocked === true,
    keys: new Set(Array.isArray(locks.lockedAffectKeys) ? locks.lockedAffectKeys : []),
  };
}

export function computeInhibition(state, currentDate = new Date()) {
  const date = currentDate instanceof Date ? currentDate : new Date(currentDate);
  const hour = date.getHours();
  const { isLateNight, isTwilight, windowLabel } = isHourInLateNight(hour, state.profile.sleepSchedule);
  const { traits, affect } = state;
  const { energy, vulnerability, arousal, anger, shame, inhibitionOverride } = affect;
  const lockInfo = getManualLockInfo(state);
  const baseGuard = 42 + 0.34 * traits.guard + 0.16 * (100 - traits.warmth);
  const circadianDiscount = isLateNight ? 22 : isTwilight ? 6 : 0;
  const fatigueDiscount = 16 * Math.max(0, (45 - energy) / 45);
  const vulnerabilityDiscount = 0.30 * vulnerability;
  const arousalDiscount = 18 * Math.max(0, (arousal - 40) / 60);
  const angerBreakDiscount = 28 * Math.max(0, (anger - 45) / 55);
  const shameBoost = 0.08 * shame;
  const isOverridden = inhibitionOverride != null || lockInfo.keys.has('inhibition');
  const computed = baseGuard - circadianDiscount - fatigueDiscount - vulnerabilityDiscount
    - arousalDiscount - angerBreakDiscount + shameBoost;
  const lockedInhibValue = inhibitionOverride != null ? inhibitionOverride : round1(clamp(affect.inhibition, 5, 98));

  return {
    inhibition: isOverridden ? lockedInhibValue : round1(clamp(computed, 5, 98)),
    isLateNight,
    hour,
    sleepWindow: windowLabel,
    breakdown: {
      baseGuard, circadianDiscount, fatigueDiscount, vulnerabilityDiscount, arousalDiscount,
      angerBreakDiscount, shameBoost, isOverridden,
    },
  };
}

/**
 * Select the most salient emotion. Fatigue and distrust compete at their low ends.
 * @param {CharacterPulseState} state
 * @returns {{key: string, label: string, icon: string, color: string, value: number, intensity: number, zone: AffectZone, zoneLabel: string, isExtreme: boolean}}
 */
export function computeDominantEmotion({ affect }) {
  const scores = {
    longing: affect.longing,
    anger: affect.anger,
    grievance: affect.grievance,
    shame: affect.shame,
    jealousy: affect.jealousy,
    vulnerability: affect.vulnerability,
    energy: affect.energy <= 24 ? (30 - affect.energy) * 3.1 : 0,
    trust: affect.trust <= 24 ? (30 - affect.trust) * 3 : 0,
    valence: Math.abs(affect.valence) * 0.92,
  };
  let key = 'valence';
  let highest = -Infinity;
  for (const [candidate, score] of Object.entries(scores)) {
    if (score >= 28 && score > highest) {
      key = candidate;
      highest = score;
    }
  }
  const value = affect[key];
  const zone = getAffectZone(key, value);
  const { label, icon, color } = AFFECT_SPECS[key];
  const intensity = key === 'energy' || key === 'trust' ? 100 - value : Math.abs(value);
  return {
    key, label, icon, color, value, intensity: round1(intensity), zone,
    zoneLabel: getZoneLabel(zone), isExtreme: zone === 'extreme_high' || zone === 'extreme_low',
  };
}

/**
 * Return the resisted step. Only the portion pushing outward past the shoulder is damped.
 * @param {number} current
 * @param {number} rawStep Already capped directional step.
 * @param {number} min
 * @param {number} max
 * @param {string} key
 * @returns {number}
 */
export function applyBoundaryResistance(current, rawStep, min, max, key) {
  const direction = Math.sign(rawStep);
  const hasLowShoulder = key === 'valence' || key === 'trust' || key === 'energy';
  if (direction === 0 || (direction < 0 && !hasLowShoulder)) return rawStep;

  const shoulder = direction > 0 ? (key === 'valence' ? 50 : 60) : (key === 'valence' ? -45 : 32);
  const edge = direction > 0 ? max : min;
  const width = Math.abs(edge - shoulder);
  if (width === 0) return rawStep;

  const start = Math.max(0, direction * (current - shoulder));
  const finish = Math.max(0, direction * (current + rawStep - shoulder));
  const outwardDistance = finish - start;
  const progressToEdge = clamp((start + finish) / (2 * width), 0, 1);
  const responsiveness = 1 - 0.72 * Math.pow(progressToEdge, 1.8);
  return rawStep - direction * outwardDistance * (1 - responsiveness);
}

/** @param {Record<string, number>} before @param {Record<string, number>} after @returns {Record<string, number>} */
function measureDeltas(before, after) {
  const result = {};
  for (const key of AFFECT_KEYS) {
    const delta = round1(after[key] - before[key]);
    if (delta !== 0) result[key] = delta;
  }
  return result;
}

/** @param {Record<string, number>} affect @param {string} key @param {number} value @returns {void} */
function setAffect(affect, key, value) {
  const { min, max } = AFFECT_SPECS[key];
  affect[key] = round1(clamp(value, min, max));
}

/**
 * Advance passive recovery and time apart. The interaction timestamp still marks the conversation.
 * @param {CharacterPulseState} state
 * @param {number} nowMs
 * @returns {{state: CharacterPulseState, elapsedHours: number, deltas: Record<string, number>}}
 */
export function applyTemporalEvolution(state, nowMs) {
  const { affect: before, meta, traits } = state;
  const affect = { ...before };
  const nextState = { ...state, affect, meta: { ...meta } };
  const elapsedHours = Math.max(0, (nowMs - meta.lastInteractionAt) / HOUR_MS);
  const lockInfo = getManualLockInfo(state);

  if (lockInfo.allLocked) {
    affect.inhibition = computeInhibition(nextState, nowMs).inhibition;
    return { state: nextState, elapsedHours, deltas: measureDeltas(before, affect) };
  }

  const checkpointHours = (meta.updatedAt - meta.lastInteractionAt) / HOUR_MS;
  const alreadyAdvanced = checkpointHours > 0.02 && meta.updatedAt !== meta.bootstrappedAt
    && round1(checkpointHours) === meta.lastSeparationHours;
  const advancedHours = Math.max(0, elapsedHours - (alreadyAdvanced ? checkpointHours : 0));

  if (advancedHours > 0.02) {
    const { baselines } = state.profile;
    const angerTau = 4 * (0.65 + 1.1 * (traits.reactivity / 100)) * (1.25 - 0.5 * (traits.empathy / 100));
    const decay = {
      shame: [5, 1.5], arousal: [baselines.arousal, 2.5], jealousy: [0, 8],
      valence: [baselines.valence, 6], vulnerability: [baselines.vulnerability, 5],
      energy: [baselines.energy, 8], anger: [0, angerTau], grievance: [0, 36],
    };
    for (const [key, [baseline, tau]] of Object.entries(decay)) {
      if (lockInfo.keys.has(key)) continue;
      setAffect(affect, key, baseline + (before[key] - baseline) * Math.exp(-advancedHours / tau));
    }

    if (!lockInfo.keys.has('longing') && elapsedHours >= 0.5 && affect.intimacy >= 16) {
      const previousHours = elapsedHours - advancedHours;
      const priorGrowth = previousHours >= 0.5 ? -Math.expm1(-previousHours / 18) : 0;
      const growth = -Math.expm1(-elapsedHours / 18) - priorGrowth;
      const rawLongingGain = (affect.intimacy / 100) * (36 + 64 * (traits.attachment / 100)) * growth;
      const projected = affect.longing + rawLongingGain * 1.055;
      const shoulder = Math.max(80, affect.longing);
      const headroom = 100 - shoulder;
      const settled = projected > shoulder && headroom > 0
        ? shoulder - headroom * Math.expm1(-(projected - shoulder) / headroom)
        : projected;
      setAffect(affect, 'longing', settled);
    }

    nextState.meta.updatedAt = nowMs;
    if (!lockInfo.keys.has('longing')) {
      nextState.meta.reunionPending = elapsedHours >= 6 && affect.longing >= 35;
    }
    nextState.meta.lastSeparationHours = round1(elapsedHours);
  }

  affect.inhibition = computeInhibition(nextState, nowMs).inhibition;
  return { state: nextState, elapsedHours, deltas: measureDeltas(before, affect) };
}

/**
 * Apply a bounded turn, then resolve the effects that transfer between affect axes.
 * @param {CharacterPulseState} state
 * @param {Record<string, number>} rawDeltas
 * @param {TurnOptions} [options]
 * @returns {{state: CharacterPulseState, appliedDeltas: Record<string, number>, dominant: ReturnType<typeof computeDominantEmotion>}}
 */
export function applyAffectTurn(state, rawDeltas, options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const source = options.source ?? 'ai';
  const reason = typeof options.reason === 'string' ? options.reason.trim() : '';
  const sensitivity = clamp(options.sensitivity, 0.5, 1.6, 1);
  const { traits, affect: before } = state;
  const affect = { ...before };
  const deltas = rawDeltas ?? {};
  const lockInfo = getManualLockInfo(state);
  const enforceLocks = source !== 'manual';

  if (enforceLocks && lockInfo.allLocked) {
    const lockedState = {
      ...state,
      affect,
      relationshipStage: deriveRelationshipStage(affect.intimacy),
      meta: {
        ...state.meta,
        updatedAt: nowMs,
        lastInteractionAt: nowMs,
        turnCount: state.meta.turnCount + Number(source === 'ai' || source === 'local'),
      },
    };
    affect.inhibition = computeInhibition(lockedState, nowMs).inhibition;
    return {
      state: lockedState,
      appliedDeltas: measureDeltas(before, affect),
      dominant: computeDominantEmotion(lockedState),
    };
  }

  for (const [key, cap] of Object.entries(PER_TURN_CAPS)) {
    const minStep = key === 'intimacy' ? -4 : key === 'longing' ? -38 : -cap;
    const maxStep = key === 'trust' ? 4 : key === 'longing' ? 12 : cap;
    let step = clamp(clamp(deltas[key], minStep / sensitivity, maxStep / sensitivity, 0) * sensitivity, minStep, maxStep);
    if (key === 'intimacy' && step > 0) {
      const resistance = (1 - traits.warmth / 100) * 0.55 + (traits.guard / 100) * 0.35;
      step *= 1 - resistance;
    }
    const { min, max } = AFFECT_SPECS[key];
    setAffect(affect, key, before[key] + applyBoundaryResistance(before[key], step, min, max, key));
  }

  if (options.isSincereComfort === true || (deltas.grievance < -3 && deltas.valence > 3)) {
    const { grievance, anger } = affect;
    setAffect(affect, 'grievance', grievance - (4 + grievance * 0.20));
    setAffect(affect, 'anger', anger - (3 + anger * 0.16));
    const relieved = Math.max(before.grievance, grievance) - affect.grievance + Math.max(before.anger, anger) - affect.anger;
    setAffect(affect, 'vulnerability', affect.vulnerability + relieved * 0.35 * (0.6 + traits.empathy / 100));
  }

  if (affect.anger >= 70 || affect.arousal >= 75) {
    const exhaustion = 4 + 3 * ((Math.max(affect.anger, affect.arousal) - 70) / 30);
    setAffect(affect, 'energy', affect.energy - exhaustion);
  }

  const reunion = options.isReunionRelease === true || state.meta.reunionPending === true;
  if (reunion) {
    const release = affect.valence >= before.valence ? 0.52 : 0.35;
    setAffect(affect, 'longing', affect.longing * (1 - release));
  }

  if (enforceLocks && lockInfo.keys.size > 0) {
    for (const lockedKey of lockInfo.keys) {
      if (lockedKey !== 'inhibition' && Object.prototype.hasOwnProperty.call(before, lockedKey)) {
        affect[lockedKey] = before[lockedKey];
      }
    }
  }

  const nextState = {
    ...state,
    affect,
    relationshipStage: deriveRelationshipStage(affect.intimacy),
    meta: {
      ...state.meta,
      updatedAt: nowMs,
      lastInteractionAt: nowMs,
      turnCount: state.meta.turnCount + Number(source === 'ai' || source === 'local'),
      reunionPending: false,
    },
  };
  affect.inhibition = computeInhibition(nextState, nowMs).inhibition;
  const appliedDeltas = measureDeltas(before, affect);
  const dominant = computeDominantEmotion(nextState);

  if (reason || Object.keys(appliedDeltas).length > 0) {
    const history = state.history.slice(-29);
    const prefix = `log_${nowMs}_${nextState.meta.turnCount}`;
    let serial = 0;
    while (history.some((entry) => entry.id === `${prefix}_${serial}`)) serial += 1;
    const entry = normalizeHistoryEntry({
      id: `${prefix}_${serial}`, timestamp: nowMs, source, reason, appliedDeltas, dominantEmotion: dominant.key,
    }, nowMs);
    nextState.history = [...history, entry];
  }

  return { state: nextState, appliedDeltas, dominant };
}
