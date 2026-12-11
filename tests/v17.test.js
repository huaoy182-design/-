import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultCharacterProfile, createDefaultSettings } from '../core/schema.js';
import {
  discoverLocalNewCharacters,
  extractStoryProse,
  hasActivePresenceInProse,
  isValidPersonalName,
} from '../core/aiExtractor.js';
import { syncLongTermAffectFromSources } from '../core/affectSyncEngine.js';
import { stepPsycheTurn } from '../core/adaptationEngine.js';
import { buildDirectorPrompt } from '../core/directorBuilder.js';
import { clearMemoryBackend, getCharacterProfile, listAllCharacters } from '../adapters/storageIdb.js';
import { findWorldInfoForCharacter, getCurrentChatKey } from '../adapters/stBridge.js';
import {
  bootstrapCharacter,
  ensureCharacterProfile,
  initPsycheAtlas,
  psycheAtlasIntercept,
  purgeNonPersonProfiles,
  resetAtlasRuntimeForTests,
  runPostTurnEvaluation,
  updateSettings,
} from '../index.js';

describe('PsycheAtlas v1.7 真名过滤闸门 + 长期情感底色双轨同步验收', () => {
  const origST = globalThis.SillyTavern;
  const origTH = globalThis.TavernHelper;

  afterEach(() => {
    resetAtlasRuntimeForTests();
    clearMemoryBackend();
    if (origST === undefined) delete globalThis.SillyTavern;
    else globalThis.SillyTavern = origST;
    if (origTH === undefined) delete globalThis.TavernHelper;
    else globalThis.TavernHelper = origTH;
  });

  it('1. 严格真名过滤闸门：拦截合欢宗长老、时间基准、母亲、玉简与日常灵器，放行苏灿灿与陆梦', () => {
    for (const bad of ['合欢宗长老', '时间基准', '母亲', '玉简与日常灵器', '坊市', '师尊', '掌门', '神秘人']) {
      expect(isValidPersonalName(bad), `应拦截非人名: ${bad}`).toBe(false);
    }
    for (const good of ['苏灿灿', '陆梦', '白露', '林晚晴', 'Alice']) {
      expect(isValidPersonalName(good), `应放行真名: ${good}`).toBe(true);
    }
  });

  it('2. 双轨同步：角色卡/状态栏已有属性实时同步且不双算，未提供的维度由插件自主慢速演化', () => {
    const prof = createDefaultCharacterProfile({ characterKey: '陆梦', characterName: '陆梦' });

    // 模拟酒馆 MVU 变量提供 好感度=72、被掌控度=64、额外属性 醋意值=38；未提供 信任度/欲望度/依赖度
    const syncRes = syncLongTermAffectFromSources(prof, {
      hostVariables: {
        stat_data: {
          陆梦: {
            好感度: 72,
            被掌控度: { value: 64 },
            醋意值: 38,
            灵石: 500, // 非情感属性，应被忽略
          },
        },
      },
      recentMessages: [],
      nowMs: 1000,
    });

    expect(syncRes.longTermAffect.affection).toBe(72);
    expect(syncRes.longTermAffect.submission).toBe(64);
    expect(syncRes.longTermAffect.syncMeta.affection.mode).toBe('synced');
    expect(syncRes.longTermAffect.syncMeta.submission.mode).toBe('synced');
    expect(syncRes.longTermAffect.syncMeta.trust.mode).toBe('autonomous');
    expect(syncRes.longTermAffect.syncMeta.desire.mode).toBe('autonomous');
    expect(syncRes.longTermAffect.syncedExtras.map((e) => e.key)).toEqual(['醋意值']);

    // 将同步结果写入档案并跑一轮正向支持演化：synced 的好感度严格保持 72，autonomous 的信任度/欲望度自主上涨
    prof.longTermAffect = syncRes.longTermAffect;
    const trustBefore = prof.longTermAffect.trust;
    const desireBefore = prof.longTermAffect.desire;
    const step = stepPsycheTurn(prof, {
      eventId: 'evt_dual_1',
      summary: '你温柔安抚了陆梦',
      cues: [{ type: 'relatedness_support', intensity: 0.9, text: '我陪你' }],
    });

    expect(step.profile.longTermAffect.affection).toBe(72);
    expect(step.profile.longTermAffect.submission).toBe(64);
    expect(step.profile.longTermAffect.trust).toBeGreaterThan(trustBefore);
    expect(step.profile.longTermAffect.desire).toBeGreaterThan(desireBefore);

    // 验证导演指令包含「长期关系底色」与「同步属性：醋意值38」
    const prompt = buildDirectorPrompt(step.profile);
    expect(prompt).toContain('长期关系底色：好感72');
    expect(prompt).toContain('醋意值38');
  });

  it('3. 端到端：从回复状态栏同步属性 + 一键清理历史非人名条目', async () => {
    const injected = [];
    const mockChat = [];

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'v17_sync_chat',
        getCurrentChatId: () => 'v17_sync_chat',
        name2: '修仙世界',
        characters: [{ name: '修仙世界', avatar: 'w.png', description: '' }],
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_k, txt) => injected.push(txt),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ autoEnrollOnChat: false, api: { baseUrl: '', apiKey: '', model: '' } }));
    await initPsycheAtlas();
    const chatKey = getCurrentChatKey();

    // 预塞历史误入条目 + 两个真名角色
    await ensureCharacterProfile('合欢宗长老', '合欢宗长老');
    await ensureCharacterProfile('时间基准', '时间基准');
    await ensureCharacterProfile('母亲', '母亲');
    await ensureCharacterProfile('玉简与日常灵器', '玉简与日常灵器');
    await ensureCharacterProfile('苏灿灿', '苏灿灿');
    await ensureCharacterProfile('陆梦', '陆梦');

    const purge = await purgeNonPersonProfiles();
    expect(purge.removed.sort()).toEqual(['合欢宗长老', '时间基准', '母亲', '玉简与日常灵器'].sort());
    expect((await listAllCharacters(chatKey)).map((c) => c.characterName).sort()).toEqual(['苏灿灿', '陆梦'].sort());

    // 助手回复中带有状态栏
    mockChat.push({
      is_user: false,
      name: '修仙世界',
      mes: '苏灿灿红着脸轻轻拉住你的衣袖。\n【苏灿灿】好感度：81 | 依赖度：67 | 占有欲：54 | 黑化值：12',
    });

    await runPostTurnEvaluation();
    const su = await getCharacterProfile('苏灿灿', { chatKey });
    expect(su.longTermAffect.affection).toBe(81);
    expect(su.longTermAffect.dependence).toBe(67);
    expect(su.longTermAffect.desire).toBe(54);
    expect(su.longTermAffect.syncMeta.affection.mode).toBe('synced');
    expect(su.longTermAffect.syncedExtras.some((e) => e.key === '黑化值' && e.value === 12)).toBe(true);

    await psycheAtlasIntercept(mockChat, 4096, () => {}, 'normal');
    expect(injected[injected.length - 1]).toContain('好感81');
    expect(injected[injected.length - 1]).toContain('黑化值12');
  });

  it('4. 世界书主次词条隔离防串人：母亲词条 keys 含女儿名时，绝不把母亲性格/创伤混入女儿底色与叙事', async () => {
    const mockEntries = [
      {
        bookName: '家族人物志',
        uid: '1',
        comment: '人物详情：苏灿灿',
        keys: ['苏灿灿'],
        keysecondary: [],
        content: '苏灿灿是活泼女儿，性格热情开朗、正直守信。',
        constant: false,
      },
      {
        bookName: '家族人物志',
        uid: '2',
        comment: '柳如烟（苏灿灿的母亲）',
        keys: ['柳如烟', '苏灿灿', '母亲'],
        keysecondary: [],
        content: '柳如烟是苏灿灿的母亲，性格易怒焦虑、寡言冷淡，早年曾遭遇严重背叛阴影。',
        constant: false,
      },
    ];

    const split = findWorldInfoForCharacter('苏灿灿', mockEntries);
    expect(split.primaryEntries.map((e) => e.uid)).toEqual(['1']);
    expect(split.relatedEntries.map((e) => e.uid)).toEqual(['2']);
    expect(split.primaryLoreText).toContain('热情开朗');
    expect(split.primaryLoreText).not.toContain('易怒焦虑');

    // 端到端建档验收：女儿苏灿灿只吃主词条，绝不沾染母亲的「易怒焦虑/寡言/背叛」
    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'mother_daughter_iso_chat',
        getCurrentChatId: () => 'mother_daughter_iso_chat',
        name2: '家族物语',
        characters: [{ name: '家族物语', avatar: 'fam.png', description: '' }],
        world_info: { globalSelect: ['家族人物志'] },
        loadWorldInfo: async () => ({
          entries: {
            '1': { uid: 1, key: ['苏灿灿'], comment: '人物详情：苏灿灿', content: '苏灿灿性格热情开朗、正直守信。' },
            '2': { uid: 2, key: ['柳如烟', '苏灿灿', '母亲'], comment: '柳如烟（苏灿灿的母亲）', content: '柳如烟是苏灿灿的母亲，性格易怒焦虑、寡言冷淡，早年遭遇背叛阴影。' },
          },
        }),
        chat: [],
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: () => {},
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ api: { baseUrl: '', apiKey: '', model: '' } }));
    await initPsycheAtlas();
    const chatKey = getCurrentChatKey();
    await ensureCharacterProfile('苏灿灿', '苏灿灿', { readWorldInfo: false });

    const res = await bootstrapCharacter('苏灿灿', true);
    expect(res.ok).toBe(true);
    expect(res.message).toContain('已隔离 1 条关联他人词条防串人');

    const su = await getCharacterProfile('苏灿灿', { chatKey });
    expect(su.layer2_traits.hexaco.extraversion).toBeGreaterThanOrEqual(70);
    expect(su.layer2_traits.hexaco.emotionality).toBe(50); // 未被母亲「易怒焦虑」污染
    expect(su.immutableCore.summary).not.toMatch(/易怒|寡言|背叛|母亲/);
  });

  it('5. 正文在场判定（参照 LittleWhiteBox）：只读取在正文说话/行动的人物，过滤顺口提及、思考块与状态栏里的缺席人物', () => {
    const rawMsg = [
      '<think>林清雪还在后山闭关，先不让她出场。</think>',
      '苏灿灿端起茶杯轻笑一声：“我听说林清雪昨天闭关了，沈墨前两天也刚去坊市采购。”',
      '旁白里提起叶辰的名字，只是顺口带过。',
      '<status>【沈墨】好感度：40</status>',
    ].join('\n');

    const prose = extractStoryProse(rawMsg);
    expect(prose).not.toContain('<think>');
    expect(prose).not.toContain('好感度：40');

    // 苏灿灿在正文里真实行动并说话 -> true
    expect(hasActivePresenceInProse('苏灿灿', prose)).toBe(true);
    // 林清雪只在思考块与别人台词里被“听说” -> false
    expect(hasActivePresenceInProse('林清雪', prose)).toBe(false);
    // 沈墨只在台词与状态栏里出现 -> false
    expect(hasActivePresenceInProse('沈墨', prose)).toBe(false);
    // 叶辰只在旁白“提起”里路过提及 -> false
    expect(hasActivePresenceInProse('叶辰', prose)).toBe(false);

    const worldEntries = [
      { comment: '苏灿灿', keys: ['苏灿灿'], content: '姓名：苏灿灿，性格热情开朗。' },
      { comment: '林清雪', keys: ['林清雪'], content: '姓名：林清雪，性格清冷孤傲。' },
      { comment: '沈墨', keys: ['沈墨'], content: '姓名：沈墨，性格沉稳内敛。' },
      { comment: '叶辰', keys: ['叶辰'], content: '姓名：叶辰，性格果决。' },
    ];

    const discovered = discoverLocalNewCharacters(
      [{ role: 'assistant', name: '仙侠世界', content: rawMsg }],
      [],
      worldEntries,
    );
    expect(discovered.map((d) => d.name)).toEqual(['苏灿灿']);
  });
});
