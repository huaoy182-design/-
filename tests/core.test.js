import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDefaultCharacterState, normalizeCharacterState } from '../core/schema.js';
import {
  PER_TURN_CAPS, applyAffectTurn, applyBoundaryResistance, applyTemporalEvolution,
  computeDominantEmotion, computeInhibition, getAffectZone, getZoneLabel, isHourInLateNight,
} from '../core/affectEngine.js';
import { buildDirectorPrompt, buildLivePreviewSummary, computeMicroExpressionMetrics } from '../core/expressionDirector.js';
import {
  applyCharacterBootstrapState, buildCharacterBootstrapPrompt, buildMultiCharacterTunePrompt,
  detectPresentCharacters, estimateLocalTurnDeltas, extractLocalBootstrap, safeParseJson,
} from '../core/autoTuner.js';

const noon = new Date(2026, 11, 9, 12);
const night = new Date(2026, 11, 10, 2);
const now = noon.getTime();
const hourMs = 3_600_000;
const name = '林秋';
const base = () => createDefaultCharacterState({ now, characterName: name, characterKey: 'lin' });

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeDeep);
    Object.freeze(value);
  }
  return value;
}

function withAffect(affect) {
  return normalizeCharacterState({ characterName: name, affect }, { now });
}

describe('core module boundaries', () => {
  it('contains no host dependencies, non-browser imports, or unfinished implementations', () => {
    const folder = new URL('../core/', import.meta.url);
    const modules = readdirSync(folder).filter((file) => file.endsWith('.js'));
    expect(modules).toEqual(expect.arrayContaining(['schema.js', 'affectEngine.js', 'expressionDirector.js', 'autoTuner.js']));
    for (const file of modules) {
      const source = readFileSync(new URL(file, folder), 'utf8');
      // The schema's architectural comment names the dependencies it excludes.
      const code = source.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/[^\r\n]*/gm, '');
      expect(code, file).not.toMatch(/\b(?:window|document|indexedDB|IndexedDB|localStorage|SillyTavern|fetch|XMLHttpRequest)\b/);
      expect(code, file).not.toMatch(/\brequire\s*\(|\bmodule\.exports|\bexports\.|["']node:/);
      expect(source, file).not.toMatch(/\/\/\s*(?:TODO|FIXME|simplified)\b|not implemented|\bstub\b/i);
      for (const match of code.matchAll(/\bfrom\s+["']([^"']+)["']/g)) expect(match[1], file).toMatch(/^\.\.?\/.*\.js$/);
    }
  });
});

describe('affect zones and inhibition', () => {
  it.each([
    ['valence', -72, 'extreme_low'], ['valence', -71.9, 'low'], ['valence', -28, 'normal'],
    ['valence', 34, 'normal'], ['valence', 34.1, 'elevated'], ['valence', 75, 'extreme_high'],
    ['energy', 14, 'extreme_low'], ['energy', 14.1, 'low'], ['trust', 35, 'normal'],
    ['trust', 65, 'elevated'], ['energy', 85, 'extreme_high'], ['anger', 0, 'low'],
    ['jealousy', 0, 'low'], ['arousal', 18, 'normal'], ['shame', 65, 'elevated'],
    ['shame', 85, 'extreme_high'], ['intimacy', 24.9, 'low'], ['inhibition', 25, 'normal'],
  ])('classifies %s at %s as %s', (key, value, zone) => {
    expect(getAffectZone(key, value)).toBe(zone);
  });

  it('gives calm, intense, and low-resource states their own dominant readouts', () => {
    expect(computeDominantEmotion(base())).toMatchObject({ key: 'valence', isExtreme: false });
    expect(computeDominantEmotion(withAffect({ anger: 85, shame: 82 })))
      .toMatchObject({ key: 'anger', value: 85, zoneLabel: '🔥 极端爆发', isExtreme: true });
    expect(computeDominantEmotion(withAffect({ energy: 10, trust: 15 })))
      .toMatchObject({ key: 'energy', value: 10, zoneLabel: '🔥 极端低谷', isExtreme: true });
    expect(getZoneLabel('elevated')).toBe('外溢');
  });

  it('handles both sleep interval shapes and adjacent twilight hours', () => {
    const crossing = { lateNightStartHour: 23, lateNightEndHour: 5 };
    const sameDay = { lateNightStartHour: 1, lateNightEndHour: 7 };
    expect(isHourInLateNight(23, crossing)).toMatchObject({ isLateNight: true, windowLabel: '23:00–05:00' });
    expect(isHourInLateNight(0, crossing)).toMatchObject({ isLateNight: true, isTwilight: false });
    expect(isHourInLateNight(5, crossing)).toMatchObject({ isLateNight: false, isTwilight: true });
    expect(isHourInLateNight(22, crossing)).toMatchObject({ isLateNight: false, isTwilight: true });
    expect(isHourInLateNight(1, sameDay).isLateNight).toBe(true);
    expect(isHourInLateNight(6, sameDay).isLateNight).toBe(true);
    expect(isHourInLateNight(7, sameDay).isLateNight).toBe(false);
    expect(isHourInLateNight(22, sameDay).isTwilight).toBe(false);
  });

  it('computes each inhibition contribution while honoring a lock', () => {
    const state = freezeDeep(withAffect({ energy: 20, vulnerability: 30, arousal: 60, anger: 65, shame: 50 }));
    const report = computeInhibition(state, night);
    expect(report).toMatchObject({ isLateNight: true, hour: 2, sleepWindow: '23:00–05:00' });
    expect(report.breakdown).toMatchObject({ baseGuard: 67, circadianDiscount: 22, vulnerabilityDiscount: 9,
      arousalDiscount: 6, shameBoost: 4, isOverridden: false });
    expect(report.breakdown.fatigueDiscount).toBeCloseTo(16 * 25 / 45);
    expect(report.breakdown.angerBreakDiscount).toBeCloseTo(28 * 20 / 55);
    expect(report.inhibition).toBe(14.9);
    const locked = { ...state, affect: { ...state.affect, inhibitionOverride: 76.5 } };
    expect(computeInhibition(locked, night)).toMatchObject({ inhibition: 76.5,
      breakdown: { ...report.breakdown, isOverridden: true } });
  });
});

describe('affect transitions', () => {
  it('caps raw spikes and still allows repeated offenses to cross the extreme boundary', () => {
    expect(Object.isFrozen(PER_TURN_CAPS)).toBe(true);
    expect(PER_TURN_CAPS).toEqual({ valence: 18, arousal: 20, energy: 15, longing: 35, intimacy: 3.5, trust: 12,
      jealousy: 16, anger: 20, grievance: 15, shame: 22, vulnerability: 16 });
    const original = freezeDeep(base());
    const spike = freezeDeep({ anger: 999, shame: 999, trust: 999 });
    const first = applyAffectTurn(original, spike, { now, sensitivity: 1.6 });
    expect(first.appliedDeltas).toMatchObject({ anger: 20, shame: 22, trust: 4 });
    expect(first.state.affect.anger).toBeLessThan(85);
    expect(first.state.affect.shame).toBeLessThan(85);
    expect(first.state.affect.trust).toBeLessThan(85);

    let result = first;
    for (let turn = 2; turn <= 6; turn += 1) {
      result = applyAffectTurn(freezeDeep(result.state), { anger: 999 }, { now: now + turn });
    }
    expect(result.state.affect.anger).toBeGreaterThanOrEqual(85);
    expect(result.dominant).toMatchObject({ key: 'anger', zone: 'extreme_high' });
    expect(result.state.affect.energy).toBeLessThan(original.affect.energy);
    expect(result.state.meta.turnCount).toBe(6);
  });

  it('dampens only the outward portion and keeps ordinary and calming movement responsive', () => {
    expect(applyBoundaryResistance(50, 10, 0, 100, 'anger')).toBe(10);
    expect(50 + applyBoundaryResistance(50, 35, 0, 100, 'longing')).toBeLessThan(85);
    expect(applyBoundaryResistance(85, 20, 0, 100, 'anger')).toBeLessThan(12);
    expect(applyBoundaryResistance(85, -20, 0, 100, 'anger')).toBe(-20);
    expect(applyBoundaryResistance(-85, -18, -100, 100, 'valence')).toBeGreaterThan(-12);
    expect(applyBoundaryResistance(-85, 18, -100, 100, 'valence')).toBe(18);
    expect(applyBoundaryResistance(18, -12, 0, 100, 'trust')).toBeGreaterThan(-12);
    expect(applyBoundaryResistance(18, 12, 0, 100, 'trust')).toBe(12);
  });

  it('applies asymmetric caps, trait resistance, overrides, and bounded history', () => {
    const start = freezeDeep(withAffect({ longing: 42, intimacy: 24, inhibitionOverride: 47 }));
    const rise = applyAffectTurn(start, { longing: 999, intimacy: 999, trust: 999 }, { now, source: 'local', reason: '相伴' });
    expect(rise.appliedDeltas).toMatchObject({ longing: 12, trust: 4, intimacy: 1.9 });
    expect(rise.state.relationshipStage).toBe('acquaintance');
    expect(rise.state.affect.inhibition).toBe(47);
    expect(rise.state.meta.turnCount).toBe(1);
    const fall = applyAffectTurn(rise.state, { longing: -999, intimacy: -999, trust: -999 }, { now, source: 'manual' });
    expect(fall.appliedDeltas).toMatchObject({ longing: -38, intimacy: -4, trust: -12 });
    expect(fall.state.meta.turnCount).toBe(1);
    expect(fall.state.history[0]).toMatchObject({ source: 'local', timestamp: now, reason: '相伴' });
    let repeated = fall.state;
    for (let i = 0; i < 35; i += 1) repeated = applyAffectTurn(repeated, {}, { now, source: 'manual', reason: '观察' }).state;
    expect(repeated.history).toHaveLength(30);
    expect(new Set(repeated.history.map((entry) => entry.id)).size).toBe(30);
  });

  it('grows longing only for an established bond and discharges it on reunion', () => {
    const bonded = freezeDeep(normalizeCharacterState({ affect: { intimacy: 82 }, traits: { attachment: 85 } }, { now }));
    const evolved = applyTemporalEvolution(bonded, now + 48 * hourMs);
    expect(evolved).toMatchObject({ elapsedHours: 48, state: { meta: { reunionPending: true, lastSeparationHours: 48 } } });
    expect(evolved.state.affect.longing).toBeGreaterThan(70);
    expect(evolved.state.affect.trust).toBe(bonded.affect.trust);
    expect(evolved.state.affect.intimacy).toBe(bonded.affect.intimacy);
    const stranger = applyTemporalEvolution(withAffect({ intimacy: 10 }), now + 48 * hourMs);
    expect(stranger.state.affect.longing).toBe(5);
    expect(stranger.deltas).not.toHaveProperty('longing');
    expect(stranger.state.meta.reunionPending).toBe(false);
    const reunion = applyAffectTurn(freezeDeep(evolved.state), { valence: 6 }, { now: now + 48 * hourMs });
    expect(reunion.appliedDeltas.longing).toBeLessThan(-25);
    expect(reunion.state.meta).toMatchObject({ reunionPending: false, lastInteractionAt: now + 48 * hourMs });
    const difficultReunion = applyAffectTurn(evolved.state, { valence: -6 }, { now: now + 48 * hourMs });
    expect(difficultReunion.state.affect.longing).toBeGreaterThan(reunion.state.affect.longing);
    expect(applyTemporalEvolution(evolved.state, now + 48 * hourMs).deltas).toEqual({});
  });

  it('decays shame rapidly while grievance lingers and yields to sincere comfort', () => {
    const start = freezeDeep(withAffect({ grievance: 90, shame: 90, anger: 40 }));
    const advanced = applyTemporalEvolution(start, now + 6 * hourMs).state;
    expect(advanced.affect.shame).toBeCloseTo(6.6, 1);
    expect(advanced.affect.grievance).toBeCloseTo(76.2, 1);
    const comfort = applyAffectTurn(advanced, {}, { now: now + 6 * hourMs, isSincereComfort: true });
    expect(comfort.appliedDeltas.grievance).toBeLessThan(0);
    expect(comfort.appliedDeltas.anger).toBeLessThan(0);
    expect(comfort.appliedDeltas.vulnerability).toBeCloseTo(0.385 * (-comfort.appliedDeltas.grievance - comfort.appliedDeltas.anger), 1);
    expect(applyAffectTurn(advanced, { grievance: -4, valence: 5 }, { now }).appliedDeltas.vulnerability).toBeGreaterThan(0);
  });

  it('refreshes inhibition during a negligible interval without advancing affect', () => {
    const state = withAffect({ anger: 50, shame: 50, inhibition: 98 });
    const updated = applyTemporalEvolution(state, now + 10_000);
    expect(updated.deltas).toEqual({ inhibition: computeInhibition(state, now + 10_000).inhibition - 98 });
    expect(updated.state.meta).toEqual(state.meta);
  });
});

describe('expression direction', () => {
  it('changes numeric and embodied cues for every adjacent point on the shame slider', () => {
    const metrics = [51, 52, 53].map((shame) => computeMicroExpressionMetrics(withAffect({ shame }), noon));
    expect(new Set(metrics.map((item) => item.speechFragmentation)).size).toBe(3);
    expect(new Set(metrics.map((item) => item.vocalTone)).size).toBe(3);
    expect(new Set(metrics.map((item) => item.eyeAndPostureCue)).size).toBe(3);
    const prompts = [51, 52, 53].map((shame) => buildDirectorPrompt(withAffect({ shame }), { currentDate: noon }));
    expect(new Set(prompts).size).toBe(3);
    expect(prompts[1]).toContain('羞耻 52点');
    expect(prompts[1]).toMatch(/句式停顿破碎度 \d+\.\d%/);

    const calm = buildLivePreviewSummary(withAffect({ shame: 50 }), noon);
    expect(calm.activeExtremes).toEqual([]);
    expect(calm.promptPreview).toContain('按日常音量与对话节奏接话');
    expect(calm.promptPreview).not.toContain('[⚠️极端情绪最高优接管');
    expect(calm.previewLines.join('\n')).toContain('口是心非');
  });

  it.each(['valence', 'arousal', 'energy', 'longing', 'intimacy', 'trust', 'jealousy', 'anger', 'grievance', 'shame', 'vulnerability', 'inhibitionOverride'])(
    'shows one point of %s even underneath a different dominant emotion', (key) => {
      const initial = computeMicroExpressionMetrics(withAffect({ anger: 70, [key]: 50 }), noon);
      const increased = computeMicroExpressionMetrics(withAffect({ anger: 70, [key]: 51 }), noon);
      const quantitative = (m) => [m.speechFragmentation, m.proactiveClinginess, m.thornyDefensiveness, m.softnessYield];
      expect(quantitative(initial)).not.toEqual(quantitative(increased));
      expect([initial.vocalTone, initial.eyeAndPostureCue]).not.toEqual([increased.vocalTone, increased.eyeAndPostureCue]);
    },
  );

  it.each([
    ['longing', 90], ['grievance', 88], ['shame', 89], ['anger', 91], ['energy', 10],
    ['trust', 14], ['jealousy', 85], ['vulnerability', 85], ['arousal', 85], ['valence', -72], ['valence', 75],
  ])('puts extreme %s (%s) at the top with specific physical acting', (key, value) => {
    const state = withAffect({ [key]: value });
    const metrics = computeMicroExpressionMetrics(state, noon);
    expect(metrics.extremeOverrides).toEqual([expect.objectContaining({ key, directive: expect.stringMatching(/。$/) })]);
    const prompt = buildDirectorPrompt(state, { currentDate: noon });
    expect(prompt.startsWith('[⚠️极端情绪最高优接管 · 打破日常克制]\n')).toBe(true);
    expect(prompt).toContain(metrics.extremeOverrides[0].directive);
    expect(prompt).toContain(`[心脉·实时情绪与具身表演导演 — ${name}]`);
  });

  it('retains whole lines under small budgets and reports simultaneous cues in the live preview', () => {
    const state = freezeDeep(normalizeCharacterState({ characterName: name, affect: { arousal: 90, anger: 88, longing: 46, trust: 14 },
      meta: { reunionPending: true } }, { now }));
    const preview = buildLivePreviewSummary(state, noon);
    const full = preview.promptPreview;
    expect(full).toBe(buildDirectorPrompt(state, { currentDate: noon }));
    expect(preview.activeExtremes.map(({ key }) => key)).toEqual(['anger', 'arousal', 'trust', 'reunion']);
    expect(full).toContain('[核心情绪脉冲]');
    expect(full).toContain('[定量表演配比]');
    expect(full).toContain('[具身微表情与声线锚点]');
    expect(full.length).toBeLessThanOrEqual(1150);
    const fullLines = full.split('\n');
    for (const maxChars of [0, 12, 27, 74, 130, 260, 300]) {
      const short = buildDirectorPrompt(state, { currentDate: noon, maxChars });
      expect(short.length).toBeLessThanOrEqual(maxChars);
      if (short) expect(short.split('\n').every((line) => fullLines.includes(line))).toBe(true);
    }
  });

  it('shows a restrained character through physical leakage and an expressive one through candid words', () => {
    const state = withAffect({ shame: 52 });
    const restrained = { ...state, traits: { ...state.traits, expressiveness: 0 } };
    const expressive = { ...state, traits: { ...state.traits, expressiveness: 100 } };
    expect(computeMicroExpressionMetrics(restrained, noon).pacingDirective).toContain('视线、指尖');
    expect(computeMicroExpressionMetrics(expressive, noon).pacingDirective).toContain('直接说出当下的感受');
    expect(buildDirectorPrompt(expressive, { currentDate: night })).not.toBe(buildDirectorPrompt(expressive, { currentDate: noon }));
  });
});

describe('automatic tuning and lore bootstrap', () => {
  it('parses dirty markdown JSON while keeping strings, quotes, and slash pairs intact', () => {
    const raw = '<think>{"ignore":true}</think>结果如下\n```json\n{\n'
      + '"updates": [{"reason": "引号\\\" // 仍在字符串", "ref": "https://example.com/", "tag": "<think>原文</think>",},], // 说明\n'
      + '}\n```\n以上。';
    expect(safeParseJson(raw)).toEqual({ ok: true, data: { updates: [{
      reason: '引号" // 仍在字符串', ref: 'https://example.com/', tag: '<think>原文</think>',
    }] } });
    expect(safeParseJson('结果为以下内容：[{"value":1,},]。')).toEqual({ ok: true, data: [{ value: 1 }] });
    expect(safeParseJson('bad {"value":}')).toMatchObject({ ok: false, rawText: 'bad {"value":}', error: expect.any(String) });
    expect(safeParseJson(null)).toMatchObject({ ok: false });
  });

  it('keeps the active character first and finds secondary names or keys in four messages', () => {
    const known = freezeDeep([['yue', '月宁'], ['riven.png', '锐雯'], ['lin', name], ['zhen', '秦真'], ['an', '阿']]
      .map(([characterKey, characterName]) => createDefaultCharacterState({ now, characterKey, characterName })));
    const recent = freezeDeep([{ content: '秦真来过。' }, { content: '阿。' }, { content: '月宁，你听见了吗？' },
      { name: 'RIVEN.PNG', content: '听见了。' }, { content: '现在散会。' }]);
    const present = detectPresentCharacters(recent, known, 'LIN');
    expect(present.map((state) => state.characterKey)).toEqual(['lin', 'yue', 'riven.png']);
    const many = detectPresentCharacters([{ content: '月宁、锐雯、秦真和 an 都在。' }], new Map(known.map((s) => [s.characterKey, s])), 'lin');
    expect(many).toHaveLength(4);
    const prompt = buildMultiCharacterTunePrompt(present, recent);
    expect(prompt.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(prompt[0].content).toContain('isSincereComfort');
    expect(JSON.parse(prompt[1].content).characters.map((state) => state.characterKey)).toEqual(['lin', 'yue', 'riven.png']);
  });

  it('detects comfort, personal triggers, shyness, third-party cues, and neglect locally', () => {
    const state = freezeDeep(normalizeCharacterState({ affect: { intimacy: 55 }, profile: { landmines: ['假装没听见'], soothers: ['热茶'] } }, { now }));
    const comfort = estimateLocalTurnDeltas(state, [{ role: 'user', content: '对不起，是我不对。我给你倒杯热茶。' },
      { role: 'assistant', content: '我、我才没有脸红……' }]);
    expect(comfort).toMatchObject({ isSincereComfort: true, deltas: { valence: 7, grievance: -7, shame: 5 } });
    const conflict = estimateLocalTurnDeltas(state, [{ role: 'user', content: '我假装没听见。你前任是谁？！' }]);
    expect(conflict.isSincereComfort).toBe(false);
    expect(conflict.deltas.anger).toBeGreaterThan(0);
    expect(conflict.deltas.jealousy).toBeGreaterThan(0);
    expect(conflict.deltas.arousal).toBeGreaterThan(0);
    expect(estimateLocalTurnDeltas(state, [{ role: 'user', content: '哦。' }]).deltas.grievance).toBeGreaterThan(0);
    expect(estimateLocalTurnDeltas(state, [{ role: 'user', content: '对不起，你太敏感了。' }]).isSincereComfort).toBe(false);
  });

  it('extracts and applies a normalized bootstrap profile without mutating the character or payload', () => {
    const lore = '【性格特征】\n温柔、善解人意，嘴硬，戒心重。\nattachment: 85\n'
      + '【世界书设定】\n- [说话风格]：短句，口风克制。\n- [雷点]：被欺骗、失约\n'
      + '- [安抚方式]：递热茶，耐心听\n- [核心价值观]：守信、责任\n作息：01:00–07:00\n关系：青梅竹马\n初始信任度：67\n基线精力：82';
    const payload = freezeDeep(extractLocalBootstrap(name, lore));
    expect(payload.traits).toMatchObject({ warmth: 74, empathy: 74, guard: 74, expressiveness: 26, attachment: 85 });
    expect(Object.keys(payload.traits)).toHaveLength(7);
    expect(payload.profile).toMatchObject({ speechStyle: '短句，口风克制。', landmines: ['被欺骗', '失约'],
      soothers: ['递热茶', '耐心听'], coreValues: ['守信', '责任'],
      sleepSchedule: { lateNightStartHour: 1, lateNightEndHour: 7 }, baselines: { energy: 82 } });
    const state = freezeDeep(base());
    const updated = applyCharacterBootstrapState(state, payload, { now: now + 1, source: 'local' });
    expect(updated).toMatchObject({ characterKey: 'lin', traits: payload.traits, profile: payload.profile,
      affect: { intimacy: 40, trust: 67, valence: 0 }, relationshipStage: 'acquaintance',
      meta: { bootstrappedAt: now + 1, bootstrapSource: 'local', lastInteractionAt: now, turnCount: 0 } });
    expect(state.meta.bootstrappedAt).toBeNull();
    expect(buildCharacterBootstrapPrompt(name, lore)[1].content).toContain('初始信任度');
  });

  it('normalizes model bootstrap bounds and preserves existing unrelated affect', () => {
    const state = freezeDeep(withAffect({ anger: 43, inhibitionOverride: 31 }));
    const bootstrapped = applyCharacterBootstrapState(state, { traits: { warmth: 900 },
      profile: { landmines: ['失约', '失约', null], sleepSchedule: { lateNightStartHour: -5 }, baselines: { trust: 999 } },
      initialAffect: { intimacy: 500, trust: -40, valence: -500, anger: 0 } }, { now, source: 'ai' });
    expect(bootstrapped).toMatchObject({ traits: { warmth: 100, guard: 50 },
      profile: { landmines: ['失约'], sleepSchedule: { lateNightStartHour: 0, lateNightEndHour: 5 }, baselines: { trust: 95 } },
      affect: { intimacy: 100, trust: 0, valence: -100, anger: 43, inhibition: 31 }, relationshipStage: 'intimate',
      meta: { bootstrapSource: 'ai' } });
  });
});
