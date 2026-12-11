import { describe, expect, it } from 'vitest';
import { createDefaultCharacterProfile, createDefaultSettings, normalizeChatLiveliness } from '../core/schema.js';
import {
  appendCasualMemory,
  buildAntiTemplateConstraint,
  buildLivelinessTurnPlan,
  buildTimeFeelHint,
  deriveMoodTag,
  extractInnerThoughtTag,
  rollStochasticImpulse,
  selectAddressTerm,
} from '../core/livelinessEngine.js';
import { buildDirectorPrompt } from '../core/directorBuilder.js';

function makeSeededRng(values) {
  let i = 0;
  return () => {
    const v = values[i % values.length];
    i += 1;
    return v;
  };
}

describe('PsycheAtlas v1.6 活人感引擎（livelinessEngine）全量单测', () => {
  it('1. 同样状态在不同性格角色上推导出不同情绪气场标签', () => {
    const baseState = { valence: 30, arousal: 45, energy: 75, tension: 20 };

    const warmPlayful = createDefaultCharacterProfile({ characterKey: 'a', characterName: '苏灿灿' });
    warmPlayful.layer3_adaptations.state = { ...warmPlayful.layer3_adaptations.state, ...baseState };
    warmPlayful.layer2_traits.hexaco.extraversion = 88;
    warmPlayful.layer2_traits.hexaco.agreeableness = 80;
    warmPlayful.rapport.playfulness = 85;

    const coldTsundere = createDefaultCharacterProfile({ characterKey: 'b', characterName: '陆梦' });
    coldTsundere.layer3_adaptations.state = { ...coldTsundere.layer3_adaptations.state, ...baseState };
    coldTsundere.layer2_traits.hexaco.extraversion = 18;
    coldTsundere.layer2_traits.hexaco.agreeableness = 18;
    coldTsundere.rapport.intimacy = 55;
    coldTsundere.rapport.playfulness = 20;

    expect(deriveMoodTag(warmPlayful).tag).toBe('playful');
    expect(deriveMoodTag(coldTsundere).tag).toBe('tsundere');
  });

  it('2. 泛化称呼谱按亲密度门槛与情绪匹配选用，空称呼谱绝不硬编固定称呼', () => {
    const emptyProf = createDefaultCharacterProfile({ characterKey: 'empty', characterName: '无谱' });
    expect(selectAddressTerm(emptyProf, { tag: 'playful', label: '想逗弄' }).term).toBe('');

    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    prof.rapport.intimacy = 25;
    prof.rapport.addressLadder = [
      { id: '1', term: '道友', when: '客气疏离时', minIntimacy: 0, moods: ['calm', 'guarded'] },
      { id: '2', term: '小师兄', when: '熟络逗弄时', minIntimacy: 20, moods: ['playful'] },
      { id: '3', term: '阿秋', when: '极度亲密黏人时', minIntimacy: 75, moods: ['clingy'] },
    ];

    // 亲密度 25 时够不到 75 的「阿秋」，playful 情绪命中「小师兄」
    const pick1 = selectAddressTerm(prof, { tag: 'playful', label: '想逗弄' });
    expect(pick1.term).toBe('小师兄');

    // 亲密度升至 80 且黏人时，自然切到「阿秋」
    prof.rapport.intimacy = 80;
    const pick2 = selectAddressTerm(prof, { tag: 'clingy', label: '黏人' });
    expect(pick2.term).toBe('阿秋');
  });

  it('3. 随机脉冲调度器：冷却生效、高张力禁用逗弄/打断、swipe 重掷不推进轮次', () => {
    const settings = createDefaultSettings();
    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    prof.rapport.playfulness = 80;

    // 正常张力 + 低随机数 -> 触发脉冲
    const chat0 = normalizeChatLiveliness({ turnIndex: 4, impulse: { lastTurn: -10, recentTypes: [], log: [] } });
    const plan1 = buildLivelinessTurnPlan(prof, chat0, settings, { rng: makeSeededRng([0.01, 0.1]) });
    expect(plan1.impulse.triggered).toBe(true);
    expect(plan1.nextChatLiveliness.turnIndex).toBe(5);

    // 紧接着下一轮处于冷却期内（cooldown=3），即使随机数为 0.001 也不触发
    const planCooldown = buildLivelinessTurnPlan(prof, plan1.nextChatLiveliness, settings, {
      rng: makeSeededRng([0.001, 0.1]),
    });
    expect(planCooldown.impulse.triggered).toBe(false);

    // 高张力（tension=88）时，即便命中概率，也绝不会触发 topic_interrupt 或 playful_tease
    prof.layer3_adaptations.state.tension = 88;
    const impHighTen = rollStochasticImpulse(prof, chat0, settings, { rng: makeSeededRng([0.001, 0.01]) });
    if (impHighTen.triggered) {
      expect(['topic_interrupt', 'playful_tease']).not.toContain(impHighTen.type);
    }

    // swipe 重刷：不增加 turnIndex，换随机数种子可得到不同结果
    prof.layer3_adaptations.state.tension = 20;
    const swipeA = buildLivelinessTurnPlan(prof, chat0, settings, { isSwipe: true, rng: makeSeededRng([0.01, 0.05]) });
    const swipeB = buildLivelinessTurnPlan(prof, chat0, settings, { isSwipe: true, rng: makeSeededRng([0.99, 0.05]) });
    expect(swipeA.nextChatLiveliness.turnIndex).toBe(chat0.turnIndex);
    expect(swipeA.impulse.triggered).toBe(true);
    expect(swipeB.impulse.triggered).toBe(false);
  });

  it('4. 随口记忆到达 nextRecallTurn 时触发翻旧账，且更新 recalledCount 与下一次轮次', () => {
    const settings = createDefaultSettings();
    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    let chatLive = normalizeChatLiveliness({ turnIndex: 3, nextRecallTurn: 12 });
    chatLive = appendCasualMemory(chatLive, '上周随口说想去城西吃桂花糕', { turnIndex: 3 });
    chatLive.turnIndex = 11; // 下一轮就是第 12 轮

    const plan = buildLivelinessTurnPlan(prof, chatLive, settings, { rng: makeSeededRng([0.5, 0.5]) });
    expect(plan.impulse.triggered).toBe(true);
    expect(plan.impulse.type).toBe('casual_recall');
    expect(plan.impulse.promptLine).toContain('桂花糕');
    expect(plan.nextChatLiveliness.casualMemories[0].recalledCount).toBe(1);
    expect(plan.nextChatLiveliness.nextRecallTurn).toBeGreaterThanOrEqual(22);
  });

  it('5. 默认关闭现实时间感、叙事模式不输出 IM 短句或错别字、支持 <inner_thought> 解析与预算裁剪', () => {
    const defaults = createDefaultSettings();
    expect(defaults.liveliness.expressionMode).toBe('narrative');
    expect(defaults.liveliness.timeSource).toBe('off');
    expect(defaults.liveliness.innerThoughtMode).toBe('external');

    expect(buildTimeFeelHint('off').text).toBe('');
    expect(buildTimeFeelHint('real', Date.UTC(2026, 11, 11, 14, 30)).text).toContain('时间感：');

    for (let t = 0; t < 6; t += 1) {
      const line = buildAntiTemplateConstraint('narrative', t);
      expect(line).not.toMatch(/错别字|短句|气泡/);
    }

    const parsed = extractInnerThoughtTag('<inner_thought>先装作不在意，等他自己解释</inner_thought>随便你吧。');
    expect(parsed.found).toBe(true);
    expect(parsed.thought).toBe('先装作不在意，等他自己解释');
    expect(parsed.visibleText).toBe('随便你吧。');

    // 注入预算严格受 maxChars 限制，且高优先级的底色与脉冲保留在前
    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    prof.immutableCore = { summary: '嘴硬心软、重承诺', locked: true, lockedAt: 1 };
    const chatLive = normalizeChatLiveliness({ turnIndex: 5, impulse: { lastTurn: -10 } });
    const plan = buildLivelinessTurnPlan(prof, chatLive, defaults, { rng: makeSeededRng([0.01, 0.1]) });
    const prompt = buildDirectorPrompt(prof, { maxChars: 420, livelinessPlan: plan });
    expect(prompt.length).toBeLessThanOrEqual(420);
    expect(prompt).toContain('嘴硬心软、重承诺');
    expect(prompt).toMatch(/潜意识冲动|本轮亲密互动参考/);
  });
});
