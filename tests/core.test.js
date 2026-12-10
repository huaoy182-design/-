import { describe, expect, it } from 'vitest';
import { createDefaultCharacterProfile, normalizeCharacterProfile } from '../core/schema.js';
import { computeRstChannelActivation, computeTraitBiases, evaluateTemperamentResponse, getEffectiveFacet } from '../core/temperamentTrait.js';
import { evaluateCapsRules, selectGrossAndVaillant, stepPsycheTurn } from '../core/adaptationEngine.js';
import { evaluateFivePContext, recallNarrativeAnchor, recomputeLotsDiscrepancies, summarizeLotsEvidence } from '../core/narrativeLots.js';
import { buildDirectorPrompt, buildLivePreview } from '../core/directorBuilder.js';
import { applyFiveLayerBootstrap, buildFiveLayerBootstrapPrompt, buildTurnEvaluationPrompt, detectPresentCharacters,
  estimateLocalTurnEvent, extractLocalFiveLayerBootstrap, safeParseJson } from '../core/aiExtractor.js';

const NOW = 1000;
const profile = (patch = {}) => normalizeCharacterProfile({ characterName: '阿岚', ...patch }, { now: NOW });
const stateOf = (character) => character.layer3_adaptations.state;
const cue = (type, intensity = 1, text = '') => ({ type, intensity, text });
const record = (source, construct, score, extras = {}) => ({ id: `${source}_${construct}`, source, construct, score, ...extras });

describe('temperament and traits', () => {
  it.each([[0, 75], [50, 50], [100, 25], [400, 25], [undefined, 50]])('sets the rRST threshold for sensitivity %s', (sensitivity, threshold) => {
    expect(computeRstChannelActivation(sensitivity, threshold / 100)).toEqual({ threshold, activation: 0 });
    expect(computeRstChannelActivation(sensitivity, 2).activation).toBe(100);
  });

  it('increases activation with sensitivity and cue intensity', () => {
    expect([0, 50, 100].map((s) => computeRstChannelActivation(s, 0.6).activation)).toEqual([0, 20, 46.7]);
    expect([0.3, 0.6, 0.9].map((i) => computeRstChannelActivation(50, i).activation)).toEqual([0, 20, 80]);
  });

  it('maps cue families to separate channels and applies Rothbart gains', () => {
    const character = profile({ layer1_temperament: { surgency: 80, negativeAffectivity: 20, effortfulControl: 70 } });
    expect(evaluateTemperamentResponse(character, [cue('reward', 0.7), cue('public_criticism', 0.8), cue('intrusion', 0.9)])).toEqual({
      basAct: 40, fffsAct: 60, bisAct: 80, positiveGain: 52, negativeGain: 56, brakeCapacity: 70,
    });
  });

  it('inherits the HEXACO domain for a null facet and uses a zero override', () => {
    const traits = { hexaco: { agreeableness: 90 }, facets: { patience: 0, gentleness: null } };
    const character = profile({ layer2_traits: traits });
    expect(getEffectiveFacet(character, 'agreeableness', 'gentleness')).toBe(90);
    expect(getEffectiveFacet(character, 'agreeableness', 'patience')).toBe(0);
    expect(computeTraitBiases(character).angerResistance).toBeLessThan(computeTraitBiases(profile({ layer2_traits: { hexaco: traits.hexaco } })).angerResistance);
    expect(Object.values(computeTraitBiases(character)).every((value) => value >= -1 && value <= 1)).toBe(true);
  });
});

describe('adaptation and turn state', () => {
  it('raises satisfaction and frustration independently, including co-occurrence', () => {
    const character = profile({ layer3_adaptations: { state: { sdt: { autonomySat: 42, autonomyFrust: 48 } } } });
    const step = (...types) => stateOf(stepPsycheTurn(character, { cues: types.map((type) => cue(type)) }).profile).sdt;
    expect(step('autonomy_support')).toMatchObject({ autonomySat: 57, autonomyFrust: 48 });
    expect(step('autonomy_thwart')).toMatchObject({ autonomySat: 42, autonomyFrust: 63 });
    expect(step('autonomy_support', 'autonomy_thwart')).toMatchObject({ autonomySat: 57, autonomyFrust: 63 });
  });

  it('latches at 60, stays active at 45, drops below 45, and reenables after two intervening turns', () => {
    let character = profile({ layer3_adaptations: { state: { tension: 0, sdt: { autonomyFrust: 5, competenceFrust: 5, relatednessFrust: 5 } },
      capsRules: [{ id: 'retreat', cueTags: ['rejection'], ifCueText: 'back off', thenBehaviorText: '先退一步', weight: 100 }] } });
    const evaluate = (intensity, turn) => {
      const result = evaluateCapsRules(character, [cue('rejection', intensity)], turn);
      character = { ...character, layer3_adaptations: { ...character.layer3_adaptations, capsRules: result.updatedRules } };
      return result;
    };
    expect(evaluate(59 / 70.45, 0).updatedRules[0].active).toBe(false);
    expect(evaluate(60 / 70.45, 1).triggeredRules[0]).toMatchObject({ score: 60, lastTriggeredTurn: 1, active: true });
    const held = evaluate(45 / 70.45, 2);
    expect(held.updatedRules[0].active).toBe(true);
    expect(held.triggeredRules).toEqual([]);
    expect(evaluate(44 / 70.45, 2).updatedRules[0].active).toBe(false);
    expect(evaluate(1, 3).triggeredRules).toEqual([]);
    expect(evaluate(1, 4).triggeredRules).toHaveLength(1);
  });

  it('matches CAPS cue text and selects at most one coping stage and categorical defense', () => {
    const character = profile({ layer1_temperament: { effortfulControl: 95 }, layer3_adaptations: {
      capsRules: [{ id: 'rule', ifCueText: 'old promise', thenBehaviorText: '提醒承诺', weight: 100 }],
      grossRegulation: { preferredStage: 'cognitive_reappraisal' }, vaillantDefenses: { primaryLevel: 'mature', mechanisms: ['幽默', '升华'] },
    } });
    expect(evaluateCapsRules(character, [cue('rejection', 1, 'Remember our OLD PROMISE.')], 1).triggeredRules).toHaveLength(1);
    expect(selectGrossAndVaillant(character, 85)).toMatchObject({ grossStage: 'cognitive_reappraisal', vaillantLevel: 'mature', vaillantMechanism: '幽默' });
    expect(selectGrossAndVaillant(character, 0)).toMatchObject({ grossStage: null, vaillantLevel: null, vaillantMechanism: null });
  });

  it('caps each step and stays bounded under repeated pressure, then recovers toward baseline', () => {
    let character = profile({ layer3_adaptations: { schemas: [{ id: 'schema', cueTags: ['rejection'], schemaType: '抛弃' }] } });
    for (let turn = 0; turn < 50; turn += 1) {
      const previous = stateOf(character);
      character = stepPsycheTurn(character, { cues: [cue('direct_threat'), cue('rejection'), cue('autonomy_thwart')] }).profile;
      const next = stateOf(character);
      for (const key of ['valence', 'arousal', 'energy', 'tension']) {
        expect(Math.abs(next[key] - previous[key])).toBeLessThanOrEqual(15.000001);
        expect(next[key]).toBeGreaterThanOrEqual(key === 'valence' ? -100 : 0);
        expect(next[key]).toBeLessThanOrEqual(100);
      }
      expect(next.sdt.autonomyFrust).toBeLessThanOrEqual(95);
    }
    const pressured = stateOf(character);
    const activated = character.layer3_adaptations.schemas[0].activation;
    expect(activated).toBe(99.9);
    for (let turn = 0; turn < 40; turn += 1) character = stepPsycheTurn(character, {}).profile;
    expect(stateOf(character).valence).toBeGreaterThan(pressured.valence);
    expect(stateOf(character).tension).toBeCloseTo(18, 0);
    expect(stateOf(character).energy).toBeCloseTo(78, 0);
    expect(character.layer3_adaptations.schemas[0].activation).toBeLessThan(activated);
  });

  it('skips duplicate events and allows explicit reprocessing', () => {
    const character = profile();
    const event = { eventId: 'pressure', cues: [cue('direct_threat')] };
    const first = stepPsycheTurn(character, event, { now: 1200, source: 'ai' });
    expect(first.profile.history[0]).toMatchObject({ eventId: 'pressure', source: 'ai', timestamp: 1200 });
    expect(first.profile.meta).toMatchObject({ turnCount: 1, lastEventId: 'pressure' });
    const retry = stepPsycheTurn(first.profile, event);
    expect(retry.skippedDuplicate).toBe(true);
    expect(retry.profile).toBe(first.profile);
    expect(stepPsycheTurn(first.profile, event, { skipIfDuplicateEvent: false }).profile.meta.turnCount).toBe(2);
    expect(character.meta.turnCount).toBe(0);
  });

  it('freezes a character-wide lock and lets a manual turn override it', () => {
    const character = profile({ manualLocks: { characterLocked: true } });
    const event = { eventId: 'pressure', cues: [cue('rejection')] };
    expect(stepPsycheTurn(character, event)).toEqual({ profile: character, locked: true, skippedDuplicate: false });
    expect(stepPsycheTurn(character, event, { source: 'manual' }).profile.meta.turnCount).toBe(1);
  });

  it('preserves exact individually locked values while unlocked fields evolve', () => {
    const character = profile({ manualLocks: { lockedPaths: ['state.valence', 'state.energy', 'state.sdt.autonomySat', 'state.sdt.relatednessFrust'] } });
    const before = stateOf(character);
    before.valence = 1.234;
    before.sdt.autonomySat = 55.678;
    const event = { cues: [cue('rejection'), cue('autonomy_support'), cue('competence_thwart')] };
    const after = stateOf(stepPsycheTurn(character, event, { source: 'ai' }).profile);
    expect(after).toMatchObject({ valence: before.valence, energy: before.energy,
      sdt: { autonomySat: before.sdt.autonomySat, relatednessFrust: before.sdt.relatednessFrust } });
    expect(after.tension).toBeGreaterThan(before.tension);
    expect(after.sdt.competenceFrust).toBeGreaterThan(before.sdt.competenceFrust);
  });
});

describe('narrative, ecology and LOTS', () => {
  it('recalls a single relevant scene by cue or recent text', () => {
    const character = profile({ layer4_narrative: { sequenceTone: 'redemption', themeFocus: 'agency', autobiographicalReasoning: '重新做出选择',
      nuclearScenes: [{ id: 'rain', title: '雨夜', triggerKeywords: ['旧桥'] }, { id: 'court', title: '审判', triggerKeywords: ['public_criticism'] }] } });
    expect(recallNarrativeAnchor(character, [], '绕过旧桥吧')).toMatchObject({ scene: { id: 'rain' }, sequenceTone: 'redemption', themeFocus: 'agency' });
    expect(recallNarrativeAnchor(character, [cue('public_criticism')]).scene.id).toBe('court');
    expect(recallNarrativeAnchor(character, [], '今日晴朗')).toBeNull();
  });

  it('finds active 5P factors and accelerates quiet recovery with protection', () => {
    const state = { tension: 58, valence: -40 };
    const fiveP = { presenting: '疲惫', precipitating: ['拒绝', '雷声'], perpetuating: ['冲突'], protective: ['可信队友'] };
    const guarded = profile({ layer3_adaptations: { state }, layer5_ecology5p: { sceneFriction: 60, availableSupport: 50, fiveP } });
    const alone = profile({ layer3_adaptations: { state }, layer5_ecology5p: { sceneFriction: 60, availableSupport: 50 } });
    const context = evaluateFivePContext(guarded, [cue('rejection', 1, '当面拒绝')]);
    expect(context).toMatchObject({ presenting: '疲惫', precipitating: ['拒绝'], perpetuating: ['冲突'], protective: ['可信队友'] });
    expect(context.supportBoost).toBeGreaterThan(evaluateFivePContext(alone).supportBoost);
    expect(context.supportBoost).toBeLessThanOrEqual(0.15);
    expect(stateOf(stepPsycheTurn(guarded, {}).profile).tension).toBeLessThan(stateOf(stepPsycheTurn(alone, {}).profile).tension);
  });

  it('keeps missing S/O as null and computes signed differences only for numeric pairs', () => {
    const data = [record('S', ' Calm ', 75), record('O', 'ＣＡＬＭ', 25), record('S', '信任', 15), record('O', '信任', 70),
      record('S', '勇气', 0), record('O', '勇气', null), record('T', '勇气', 80), record('O', '善意', 50)];
    const result = recomputeLotsDiscrepancies(data);
    expect(result).toMatchObject([
      { construct: 'Calm', deltaSO: 50 }, { construct: '信任', deltaSO: -55 },
      { construct: '勇气', selfScore: 0, otherScore: null, deltaSO: null, maskNote: '' },
      { construct: '善意', selfScore: null, otherScore: 50, deltaSO: null, maskNote: '' },
    ]);
    expect(result[1].maskNote).toContain('旁观评价高于自评');
  });

  it('appends turn records, recomputes discrepancies, and directs the resulting blindspot', () => {
    const character = profile({ lots: { records: [record('S', '冷静', 80)] } });
    expect(buildDirectorPrompt(character)).not.toContain('内外反差：');
    const step = stepPsycheTurn(character, { eventId: 'pair', lotsRecords: [record('O', '冷静', 40)] });
    expect(step.profile.lots.discrepancies[0].deltaSO).toBe(40);
    expect(step.profile.lots.records.at(-1).eventId).toBe('pair');
    expect(summarizeLotsEvidence(step.profile).counts).toEqual({ L: 0, O: 1, T: 0, S: 1 });
    expect(buildDirectorPrompt(step.profile)).toContain('内外反差：「冷静」自评80、旁观40');
  });
});

describe('director and live preview', () => {
  it('keeps the character header and primary stance inside a strict UTF-16 budget', () => {
    const huge = '海上旧事🌊'.repeat(4000);
    const character = profile({ layer4_narrative: { sequenceTone: 'redemption', autobiographicalReasoning: huge },
      layer5_ecology5p: { fiveP: { presenting: huge, protective: [huge] } } });
    character.layer4_narrative.autobiographicalReasoning = huge;
    character.layer5_ecology5p.fiveP.presenting = huge;
    for (const maxChars of [0, 7, 31, 90, 125, 250, 1350]) {
      const prompt = buildDirectorPrompt(character, { maxChars });
      expect(prompt.length).toBeLessThanOrEqual(maxChars);
      if (maxChars >= 90) {
        expect(prompt).toContain('[心象图谱·五层心理导演 — 阿岚]');
        expect(prompt).toContain('条件反应与防御：先观察再开口');
      }
    }
  });

  it('keeps irrelevant scenes out and puts the extreme-tension override into the main action', () => {
    const character = profile({ layer3_adaptations: { state: { tension: 85 } }, layer4_narrative: { nuclearScenes: [{ id: 's1', title: '旧桥', triggerKeywords: ['旧桥'] }] } });
    const preview = buildLivePreview(character, { recentText: '他刚回家' });
    expect(preview.promptPreview).toContain('先拉开距离');
    expect(preview.promptPreview).not.toContain('叙事暗线：');
    expect(preview.dominantLabel).toBe('强烈紧绷');
    expect(buildDirectorPrompt(character, { recentText: '想起旧桥' })).toContain('叙事暗线：');
  });
});

describe('AI extraction and offline fallback', () => {
  it('parses reasoning blocks, fences, comments and trailing commas without changing quoted content', () => {
    const result = safeParseJson('<think>reasoning</think>\n```json\n{ // line\n "url": "https://example.test/a/*b*/", "arr": [1, /* interior */ 2,], }\n```');
    expect(result).toEqual({ ok: true, data: { url: 'https://example.test/a/*b*/', arr: [1, 2] } });
    expect(safeParseJson('```json\n<think>"discard</think>\n{"literal":"<think>keep</think>"}\n```<think>tail</think>'))
      .toEqual({ ok: true, data: { literal: '<think>keep</think>' } });
  });

  it.each(['{"bad": }', '{/* unclosed', '<think>unfinished', null])('returns a structured parse error for %s', (raw) => {
    expect(safeParseJson(raw)).toEqual({ ok: false, error: expect.any(String), rawText: raw });
  });

  it('lists the enrolled active character first and up to three others in recent mentions', () => {
    const roster = ['Ann', 'Anna', 'Bo', 'Chen', 'Dara', 'Eve'].map((name) => createDefaultCharacterProfile({ characterName: name, now: NOW }));
    expect(detectPresentCharacters([{ content: 'Anna speaks to Bo, Chen, Dara and Eve.' }], roster, 'Ann').map(({ characterName }) => characterName)).toEqual(['Ann', 'Anna', 'Bo', 'Chen']);
    expect(detectPresentCharacters([{ content: 'Anna speaks.' }], roster, 'missing').map(({ characterName }) => characterName)).toEqual(['Anna']);
  });

  it('builds structured prompts and a deterministic local bootstrap that can be applied safely', () => {
    const initial = profile({ layer2_traits: { hexaco: { honestyHumility: 82 } } });
    const lore = '阿岚开朗而自律。某次冲突后，从此依靠可信的队友。';
    const bootstrap = buildFiveLayerBootstrapPrompt('阿岚', lore);
    expect(bootstrap.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(bootstrap[0].content).toContain('vaillantDefenses');
    expect(JSON.parse(bootstrap[1].content).lore).toBe(lore);
    const first = extractLocalFiveLayerBootstrap('阿岚', lore);
    expect(first).toEqual(extractLocalFiveLayerBootstrap('阿岚', lore));
    expect(first.layer2_traits.hexaco.extraversion).toBeGreaterThan(50);
    expect(first.layer4_narrative.nuclearScenes).toHaveLength(1);
    expect(first.layer5_ecology5p.fiveP.protective).toHaveLength(1);
    const merged = applyFiveLayerBootstrap(initial, { layer2_traits: { hexaco: { extraversion: 75 } } }, { now: 1200, source: 'local' });
    expect(merged.layer2_traits.hexaco).toMatchObject({ extraversion: 75, honestyHumility: 82 });
    expect(merged.meta).toMatchObject({ bootstrappedAt: 1200, bootstrapSource: 'local' });
    expect(initial.layer2_traits.hexaco.extraversion).toBe(50);
  });

  it('requests per-character cues and estimates local cues and unscored LOTS evidence', () => {
    const character = profile();
    const messages = [{ name: '旅人', content: '阿岚，你看起来很冷静。由你决定。' }];
    const prompt = buildTurnEvaluationPrompt([character], messages);
    expect(prompt[0].content).toContain('lotsRecords');
    expect(JSON.parse(prompt[1].content).profiles[0].characterKey).toBe(character.characterKey);
    expect(estimateLocalTurnEvent(character, messages)).toMatchObject({ cues: [{ type: 'autonomy_support' }],
      lotsRecords: [{ source: 'O', score: null, reporter: '旅人' }] });
    expect(estimateLocalTurnEvent(character, [{ name: '阿岚', text: '我感觉自己撑不住。' }]).lotsRecords).toMatchObject([{ source: 'S', score: null }]);
    expect(estimateLocalTurnEvent(character, []).cues).toEqual([]);
  });
});
