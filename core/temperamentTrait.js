import { clamp, round1, HEXACO_SPECS } from './schema.js';

export function computeRstChannelActivation(sensitivity0to100, cueIntensity0to1) {
  const sensitivity = clamp(sensitivity0to100, 0, 100, 50) / 100;
  const intensity = clamp(cueIntensity0to1, 0, 1, 0);
  const threshold = 0.75 - 0.5 * sensitivity;
  const activation = clamp((intensity - threshold) / (1 - threshold), 0, 1, 0);
  return { threshold: round1(clamp(threshold * 100, 0, 100)), activation: round1(activation * 100) };
}

export function strongestCueIntensity(cues, types) {
  return (cues ?? []).reduce((highest, cue) => (
    types.includes(cue?.type) ? Math.max(highest, clamp(cue.intensity, 0, 1, 1)) : highest
  ), 0);
}

export function evaluateTemperamentResponse(profile, cues = []) {
  const temperament = profile.layer1_temperament ?? {};
  const basAct = computeRstChannelActivation(temperament.bas, strongestCueIntensity(cues, ['reward'])).activation;
  const fffsAct = computeRstChannelActivation(temperament.fffs, strongestCueIntensity(cues, ['direct_threat', 'public_criticism'])).activation;
  const bisAct = computeRstChannelActivation(temperament.bis, strongestCueIntensity(cues, ['goal_conflict', 'rejection', 'intrusion'])).activation;
  const surgency = clamp(temperament.surgency, 0, 100, 50) / 100;
  const negativeAffectivity = clamp(temperament.negativeAffectivity, 0, 100, 50) / 100;
  return {
    basAct,
    fffsAct,
    bisAct,
    positiveGain: round1(clamp(basAct * (0.5 + surgency), 0, 100)),
    negativeGain: round1(clamp(Math.max(fffsAct, bisAct) * (0.5 + negativeAffectivity), 0, 100)),
    brakeCapacity: round1(clamp(temperament.effortfulControl, 0, 100, 50)),
  };
}

export function getEffectiveFacet(profile, domainKey, facetKey) {
  const traits = profile.layer2_traits ?? {};
  const domain = clamp(traits.hexaco?.[domainKey], 0, 100, 50);
  return round1(clamp(traits.facets?.[facetKey] ?? domain, 0, 100, domain));
}

export function computeTraitBiases(profile) {
  const bias = (domainKey) => {
    const domain = clamp(profile.layer2_traits?.hexaco?.[domainKey], 0, 100, 50);
    const facets = HEXACO_SPECS[domainKey].facets;
    const facetMean = facets.reduce((sum, { key }) => sum + getEffectiveFacet(profile, domainKey, key), 0) / facets.length;
    return round1(clamp(((domain + facetMean) / 2 - 50) / 50, -1, 1)) || 0;
  };
  return {
    moralRestraint: bias('honestyHumility'),
    angerResistance: bias('agreeableness'),
    socialApproach: bias('extraversion'),
    emotionalSensitivity: bias('emotionality'),
    planningDiscipline: bias('conscientiousness'),
    cognitiveOpenness: bias('openness'),
  };
}
