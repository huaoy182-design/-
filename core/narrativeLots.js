import { clamp, round1 } from './schema.js';

function normalizedText(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

function matchesText(text, term) {
  if (!term) return false;
  let offset = text.indexOf(term);
  while (offset !== -1) {
    const before = text[offset - 1] ?? '';
    const after = text[offset + term.length] ?? '';
    if ((!/^[a-z0-9_]/.test(term) || !/[a-z0-9_]/.test(before)) &&
        (!/[a-z0-9_]$/.test(term) || !/[a-z0-9_]/.test(after))) return true;
    offset = text.indexOf(term, offset + term.length);
  }
  return false;
}

export function matchCueStrength(cues = [], terms = [], recentText = '') {
  const text = normalizedText(recentText);
  const keywords = terms.map(normalizedText).filter(Boolean);
  if (keywords.some((term) => matchesText(text, term))) return 1;
  return cues.reduce((highest, cue) => {
    const type = normalizedText(cue?.type);
    const cueText = normalizedText(cue?.text);
    const matched = keywords.some((term) => term === type || matchesText(cueText, term));
    return matched ? Math.max(highest, clamp(cue.intensity, 0, 1, 1)) : highest;
  }, 0);
}

export function recallNarrativeAnchor(profile, cues = [], recentText = '') {
  const narrative = profile.layer4_narrative ?? {};
  let scene = null;
  let bestStrength = 0;
  for (const candidate of narrative.nuclearScenes ?? []) {
    const strength = matchCueStrength(cues, candidate.triggerKeywords ?? [], recentText);
    if (strength > bestStrength) {
      scene = candidate;
      bestStrength = strength;
    }
  }
  return scene ? {
    scene,
    sequenceTone: narrative.sequenceTone ?? 'unencoded',
    themeFocus: narrative.themeFocus ?? 'unencoded',
    autobiographicalReasoning: narrative.autobiographicalReasoning ?? '',
  } : null;
}

export function evaluateFivePContext(profile, cues = [], recentText = '') {
  const ecology = profile.layer5_ecology5p ?? {};
  const fiveP = ecology.fiveP ?? {};
  const isMatched = (factor) => matchCueStrength(cues, [factor], recentText) > 0;
  const support = clamp(ecology.availableSupport, 0, 100, 50) / 100;
  const protective = (fiveP.protective ?? []).filter((factor) => support > 0 || isMatched(factor));
  const supportBoost = 0.08 * Math.sqrt(support) + (protective.length ? 0.07 : 0);
  return {
    presenting: fiveP.presenting ?? '',
    precipitating: (fiveP.precipitating ?? []).filter(isMatched),
    perpetuating: (fiveP.perpetuating ?? []).filter((factor) => isMatched(factor) || clamp(ecology.sceneFriction, 0, 100) >= 50),
    protective,
    supportBoost: round1(clamp(supportBoost * 100, 0, 15)) / 100,
  };
}

export function recomputeLotsDiscrepancies(records = []) {
  const pairs = new Map();
  for (const record of records) {
    if (!record || !['S', 'O'].includes(record.source)) continue;
    const key = normalizedText(record.construct);
    if (!key) continue;
    if (!pairs.has(key)) pairs.set(key, { construct: record.construct.trim().slice(0, 60) });
    if (!Number.isFinite(record.score)) continue;
    const pair = pairs.get(key);
    const previous = pair[record.source];
    if (!previous || (record.timestamp ?? 0) >= (previous.timestamp ?? 0)) pair[record.source] = record;
  }
  return [...pairs.values()].map(({ construct, S, O }) => {
    const selfScore = S ? round1(clamp(S.score, 0, 100)) : null;
    const otherScore = O ? round1(clamp(O.score, 0, 100)) : null;
    const deltaSO = selfScore === null || otherScore === null ? null : round1(clamp(selfScore - otherScore, -100, 100));
    let maskNote = '';
    if (deltaSO >= 20) maskNote = `在${construct}上，自评高于旁观评价，演出自我印象与外在表现的落差。`;
    if (deltaSO !== null && deltaSO <= -20) maskNote = `在${construct}上，旁观评价高于自评，演出外在表现与内心自评的落差。`;
    return { construct, selfScore, otherScore, deltaSO, maskNote };
  });
}

export function summarizeLotsEvidence(profile) {
  const records = profile.lots?.records ?? [];
  const counts = { L: 0, O: 0, T: 0, S: 0 };
  for (const record of records) {
    if (Object.prototype.hasOwnProperty.call(counts, record?.source)) counts[record.source] = round1(clamp(counts[record.source] + 1, 0, records.length));
  }
  const discrepancies = recomputeLotsDiscrepancies(records);
  const topBlindspot = discrepancies.reduce((strongest, item) => (
    item.deltaSO !== null && Math.abs(item.deltaSO) >= 20 &&
    (!strongest || Math.abs(item.deltaSO) > Math.abs(strongest.deltaSO)) ? item : strongest
  ), null);
  return { discrepancies, topBlindspot, counts };
}
