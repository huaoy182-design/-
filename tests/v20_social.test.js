import { describe, expect, it } from 'vitest';
import { createDefaultCharacterProfile, normalizeEcology5P } from '../core/schema.js';
import {
  applyFiveLayerBootstrap,
  buildBootstrapCoreNarrativePrompt,
  buildBootstrapPsychMetricsPrompt,
  buildFiveLayerBootstrapPrompt,
  buildLiveProjectionPrompt,
  buildTurnEvaluationPrompt,
  detectPresentCharacters,
  estimateLocalTurnEvent,
  extractLocalFiveLayerBootstrap,
  hasActivePresenceInProse,
  mergeSocialNetworkUpdates,
  safeParseJson,
} from '../core/aiExtractor.js';
import { stepPsycheTurn } from '../core/adaptationEngine.js';
import { findWorldInfoForCharacter } from '../adapters/stBridge.js';
import { buildDirectorPrompt } from '../core/directorBuilder.js';

describe('v2.0.0 微系统社会关系网络（Social Network）验收', () => {
  it('1. normalizeEcology5P 正确归一化、裁剪并按人物名去重 socialNetwork', () => {
    const eco = normalizeEcology5P({
      socialNetwork: [
        { targetName: '林夫人', relationType: 'family', roleLabel: '母亲', closeness: 120, tension: -10, powerBalance: -150, attitude: '严厉但护短' },
        { targetName: '林夫人', relationType: 'family', roleLabel: '母亲', closeness: 75, tension: 42, powerBalance: -40, attitude: '敬重中带着压抑' },
        { targetName: '陆梦', relationType: 'invalid_type', roleLabel: '闺蜜', closeness: 88, tension: 10 },
      ],
    });
    expect(eco.socialNetwork.length).toBe(2);
    const mom = eco.socialNetwork.find((r) => r.targetName === '林夫人');
    expect(mom.closeness).toBe(75);
    expect(mom.tension).toBe(42);
    expect(mom.powerBalance).toBe(-40);
    const friend = eco.socialNetwork.find((r) => r.targetName === '陆梦');
    expect(friend.relationType).toBe('other');
  });

  it('2. 本地离线抽取能从主设定与关联词条中梳理出结构化社会网络', () => {
    const primary = '苏灿灿自幼由母亲林夫人严厉管教，内心对她既敬重又畏惧；平时只和闺蜜陆梦最要好，彼此十分信任。';
    const related = '情敌沈婉清经常在宗门大比上与苏灿灿产生冲突与矛盾。';
    const boot = extractLocalFiveLayerBootstrap('苏灿灿', primary, related);
    const net = boot.layer5_ecology5p.socialNetwork;
    const names = net.map((r) => r.targetName);
    expect(names).toContain('林夫人');
    expect(names).toContain('陆梦');
    expect(names).toContain('沈婉清');
    const rival = net.find((r) => r.targetName === '沈婉清');
    expect(rival.relationType).toBe('rival');
    expect(rival.tension).toBeGreaterThanOrEqual(75);
  });

  it('3. mergeSocialNetworkUpdates 支持每轮动态演化，同时保护 manual 手动节点的身份与态度', () => {
    const existing = [
      { targetName: '林夫人', relationType: 'family', roleLabel: '母亲', closeness: 70, tension: 35, powerBalance: -30, attitude: '用户手写备注', source: 'manual' },
      { targetName: '陆梦', relationType: 'friend', roleLabel: '闺蜜', closeness: 80, tension: 15, powerBalance: 0, attitude: '无话不谈', source: 'lore' },
    ];
    const merged = mergeSocialNetworkUpdates(existing, [
      { targetName: '林夫人', relationType: 'rival', roleLabel: '篡改测试', closenessDelta: -8, tensionDelta: 10, attitude: 'AI试图覆盖' },
      { targetName: '陆梦', closenessDelta: 6, tensionDelta: -5, attitude: '刚一起化解了误会，更亲密了' },
      { targetName: '玄冥', relationType: 'mentor', roleLabel: '师尊', closeness: 60, tension: 40, attitude: '敬畏有加' },
    ], { now: 12345, source: 'chat', selfName: '苏灿灿' });

    const mom = merged.find((r) => r.targetName === '林夫人');
    expect(mom.roleLabel).toBe('母亲');
    expect(mom.attitude).toBe('用户手写备注');
    expect(mom.closeness).toBe(62);
    expect(mom.tension).toBe(45);

    const friend = merged.find((r) => r.targetName === '陆梦');
    expect(friend.closeness).toBe(86);
    expect(friend.tension).toBe(10);
    expect(friend.attitude).toContain('更亲密');

    const mentor = merged.find((r) => r.targetName === '玄冥');
    expect(mentor.relationType).toBe('mentor');
  });

  it('4. Bootstrap Prompt 与 Director Prompt 完整纳入社会关系网并优先呈现当前提及的人物', () => {
    const promptMsgs = buildFiveLayerBootstrapPrompt('苏灿灿', '主设定', '关联设定');
    expect(promptMsgs[0].content).toContain('socialNetwork');
    expect(promptMsgs[0].content).toContain('社会关系网络');

    const base = createDefaultCharacterProfile('s', '苏灿灿');
    const p = applyFiveLayerBootstrap(base, {
      layer5_ecology5p: {
        socialNetwork: [
          { targetName: '林夫人', relationType: 'family', roleLabel: '母亲', closeness: 72, tension: 48, powerBalance: -45, attitude: '敬重又压抑' },
          { targetName: '陆梦', relationType: 'friend', roleLabel: '闺蜜', closeness: 88, tension: 10, powerBalance: 0, attitude: '毫无防备' },
        ],
      },
    });
    const out = buildDirectorPrompt(p, { maxChars: 1600, recentText: '听说林夫人今晚要来检查功课' });
    expect(out).toContain('微系统社会关系网');
    expect(out).toContain('母亲·林夫人');
    expect(out).toContain('对方强势');
  });

  it('5. 依恋滑块、内隐动机(nAch/nPow/nAff)与 5P 诱发/维持因素均真实作用于导演提示词（非表面形式）', () => {
    const base = createDefaultCharacterProfile({ characterKey: 'test_real', characterName: '沈墨' });
    base.layer3_adaptations.attachment.anxiety = 82;
    base.layer3_adaptations.implicitMotives.nPow = 86;
    base.layer5_ecology5p.sceneFriction = 68;
    base.layer5_ecology5p.fiveP.precipitating = ['被当众质疑能力'];
    base.layer5_ecology5p.fiveP.perpetuating = ['习惯用冷嘲掩饰不安'];

    const out = buildDirectorPrompt(base, {
      maxChars: 1800,
      recentText: '你刚才被当众质疑能力了',
    });
    expect(out).toContain('依恋焦虑偏高');
    expect(out).toContain('内隐动机偏重掌控/影响力');
    expect(out).toContain('触发压力');
    expect(out).toContain('惯性循环');
  });

  it('6. 修复漏扫与填表失败：safeParseJson 容错前后缀文案、hasActivePresenceInProse 覆盖自然叙述且不误读、世界书前缀标题归为 primary', () => {
    const dirty = '好的，以下是分析：\n<think>先思考一下</think>\n```json\n{"immutableCore":{"summary":"外冷内热"}}\n```\n希望有帮助。';
    const parsed = safeParseJson(dirty);
    expect(parsed.ok).toBe(true);
    expect(parsed.data.immutableCore.summary).toBe('外冷内热');

    expect(hasActivePresenceInProse('苏灿灿', '苏灿灿闻言一怔，随后轻轻应了一声。')).toBe(true);
    expect(hasActivePresenceInProse('陆梦', '身旁的陆梦正静静看着这一幕。')).toBe(true);
    expect(hasActivePresenceInProse('美咲', '美咲“哼”了一声，扭过头去。')).toBe(true);
    expect(hasActivePresenceInProse('林清雪', '苏灿灿笑道：“听说林清雪最近闭关了。”')).toBe(false);
    expect(hasActivePresenceInProse('苏灿灿', '苏灿灿的母亲走过来叮嘱了几句。')).toBe(false);

    const matched = findWorldInfoForCharacter('苏灿灿', [
      { bookName: '修仙录', comment: '合欢宗·苏灿灿', keys: ['苏灿灿'], content: '性格外冷内热' },
      { bookName: '修仙录', comment: '苏灿灿的母亲', keys: ['林夫人', '苏灿灿'], content: '林夫人性格严厉' },
    ]);
    expect(matched.primaryEntries.map((e) => e.comment)).toEqual(['合欢宗·苏灿灿']);
    expect(matched.relatedEntries.map((e) => e.comment)).toEqual(['苏灿灿的母亲']);
  });

  it('7. v2.0.3 修复误标「温和耐心」与标题泄漏，且支持双通道拆包建档与套壳 JSON 解包', () => {
    const lore = '### 性格与事迹\n苏灿灿对外人毫无耐心、并不温柔、并非善良之辈，实则极其骄傲好胜且冷静自律。';
    const local = extractLocalFiveLayerBootstrap('苏灿灿', lore);
    expect(local.immutableCore.summary).not.toContain('温和耐心');
    expect(local.immutableCore.summary).not.toContain('性格与事迹');
    expect(local.immutableCore.summary).toContain('嘴硬要强');

    const p1 = buildBootstrapCoreNarrativePrompt('苏灿灿', lore, '母亲林夫人性格严厉');
    const p2 = buildBootstrapPsychMetricsPrompt('苏灿灿', lore);
    expect(p1[0].content).toContain('socialNetwork');
    expect(p2[0].content).toContain('layer1_temperament');

    const base = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    const wrapped = {
      profile: {
        immutableCore: { summary: '表里反差极大：外在骄傲冷淡、嘴硬要强，实则极其护短且重承诺。' },
        socialNetwork: [{ targetName: '林夫人', relationType: 'family', roleLabel: '母亲', closeness: 68, tension: 55, powerBalance: -40, attitude: '敬畏中带着压抑' }],
      },
    };
    const merged = applyFiveLayerBootstrap(base, wrapped, { source: 'ai' });
    expect(merged.immutableCore.summary).toContain('表里反差极大');
    expect(merged.layer5_ecology5p.socialNetwork.length).toBe(1);
    expect(merged.layer5_ecology5p.socialNetwork[0].targetName).toBe('林夫人');
  });

  it('8. v2.0.4 LOTS 自动更新：嘴硬/口是心非自动配对 S 与 O 触发 D=S-O 认知盲区并注入导演提示词', () => {
    const base = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    base.layer3_adaptations.state.tension = 58;

    const turnPrompt = buildTurnEvaluationPrompt([base], [{ role: 'assistant', name: '苏灿灿', content: '苏灿灿冷哼一声：“我才没有生气，随便你。”' }]);
    expect(turnPrompt[0].content).toContain('D=S-O');

    const localEv = estimateLocalTurnEvent(base, [
      { role: 'assistant', name: '苏灿灿', content: '苏灿灿别过脸冷声道：“我没事，才没有在意，别管我。”' },
    ]);
    expect(localEv.lotsRecords.some((r) => r.source === 'S' && r.score !== null)).toBe(true);
    expect(localEv.lotsRecords.some((r) => r.source === 'O' && r.score !== null)).toBe(true);

    const stepped = stepPsycheTurn(base, { ...localEv, eventId: 'evt_lots_1' }, { now: 2000, source: 'local' });
    expect(stepped.profile.lots.discrepancies.length).toBeGreaterThanOrEqual(1);
    const out = buildDirectorPrompt(stepped.profile, { maxChars: 1600 });
    expect(out).toContain('内外反差');
  });

  it('9. v2.0.5 严格在场隔离：只更新与注入当前场景在场人物，剥离 UpdateVariable JSON，不再把离场角色刷脏', () => {
    const su = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    const lu = createDefaultCharacterProfile({ characterKey: 'lu', characterName: '陆梦' });
    const msgs = [
      { role: 'assistant', name: 'Story', content: '陆梦在窗边品茶。' },
      { role: 'user', name: 'User', content: '我离开窗边，去街上找苏灿灿。' },
      {
        role: 'assistant',
        name: 'Story',
        content: '<UpdateVariable>\n{"name": "陆梦", "affection": 50}\n</UpdateVariable>\n苏灿灿笑着朝你挥手：“你终于来啦！”',
      },
    ];
    // 最新 2 条正文中只有苏灿灿在场，陆梦只出现在旧消息和 <UpdateVariable> JSON 里 -> 严格只判苏灿灿在场！
    const present = detectPresentCharacters(msgs, [su, lu], 'lu', { strictCurrentScene: true });
    expect(present.map((p) => p.characterName)).toEqual(['苏灿灿']);

    // estimateLocalTurnEvent 剥离 <UpdateVariable> JSON，演化日志绝不出现 "name": "陆梦"
    const ev = estimateLocalTurnEvent(su, msgs);
    expect(ev.summary).not.toContain('"name"');
    expect(ev.summary).toContain('苏灿灿');

    const projPrompt = buildLiveProjectionPrompt(su, msgs);
    expect(projPrompt[0].content).toContain('innerThought');
    expect(projPrompt[1].content).not.toContain('UpdateVariable');
  });
});
