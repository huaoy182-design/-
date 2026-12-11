import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultSettings } from '../core/schema.js';
import {
  clearMemoryBackend,
  exportAllBackup,
  getCharacterProfile,
  importAllBackup,
  listAllCharacters,
} from '../adapters/storageIdb.js';
import { callAtlasLLM, fetchAvailableModels, testAtlasApiConnection } from '../adapters/apiClient.js';
import {
  applyManualInjectionNow,
  bootstrapCharacter,
  confirmImmutableCore,
  deleteCharacterProfile,
  ensureCharacterProfile,
  getRuntimeSnapshot,
  initPsycheAtlas,
  inspectWorldInfo,
  psycheAtlasIntercept,
  resetAtlasRuntimeForTests,
  runPostTurnEvaluation,
  syncCurrentChat,
  toggleCharacterManualLock,
  togglePathLock,
  unlockAllLocks,
  updateCharacterFromUI,
  updateSettings,
  waitForAtlasQueue,
} from '../index.js';
import { getCurrentChatKey } from '../adapters/stBridge.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, '..');

function makeMockResponse(status, body) {
  const txt = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return txt;
    },
    async json() {
      return JSON.parse(txt);
    },
  };
}

describe('PsycheAtlas 心象图谱端到端闭环与静态架构守卫验收', () => {
  const origST = globalThis.SillyTavern;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    resetAtlasRuntimeForTests();
    clearMemoryBackend();
    if (origST === undefined) delete globalThis.SillyTavern;
    else globalThis.SillyTavern = origST;
    if (origFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = origFetch;
  });

  it('1. 主力 API 支持 /models 自动索引、json_object 回退、429 重试与中文错误诊断', async () => {
    const settings = createDefaultSettings({
      api: { baseUrl: 'https://relay.atlas.local/v1///', apiKey: 'sk-atlas', model: 'gemini-2.5-flash' },
    });

    const mRes = await fetchAvailableModels(settings, {
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://relay.atlas.local/v1/models');
        expect(init.headers.Authorization).toBe('Bearer sk-atlas');
        return makeMockResponse(200, { data: [{ id: 'deepseek-chat' }, { id: 'gemini-2.5-flash' }] });
      },
    });
    expect(mRes.ok).toBe(true);
    expect(mRes.models).toEqual(['deepseek-chat', 'gemini-2.5-flash']);

    let calls = 0;
    const chatRes = await callAtlasLLM(settings, [{ role: 'user', content: 'ping' }], {
      fetchImpl: async (_url, init) => {
        calls += 1;
        const b = JSON.parse(init.body);
        if (calls === 1 && b.response_format) {
          return makeMockResponse(400, { error: { message: 'response_format not supported' } });
        }
        if (calls === 2) return makeMockResponse(429, { error: { message: 'rate limit' } });
        return makeMockResponse(200, { choices: [{ message: { content: '{"ok":true}' } }] });
      },
    });
    expect(chatRes.ok).toBe(true);
    expect(calls).toBe(3);

    const probe401 = await testAtlasApiConnection(settings, {
      fetchImpl: async () => makeMockResponse(401, { error: { message: 'invalid key' } }),
    });
    expect(probe401.ok).toBe(false);
    expect(probe401.message).toContain('HTTP 401');
  });

  it('2. 全链路闭环：初始空名录 -> 一键录入角色抽取五层画像 -> 导演注入含LOTS盲区 -> 每轮演化与单路径/整角色锁定 -> 备份还原', async () => {
    const injected = [];
    const mockChat = [];

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'chat_atlas_e2e',
        name2: '林',
        characters: [
          {
            name: '林',
            avatar: 'lin.png',
            description: '表面冷静理智、实则依恋焦虑极高的法医。曾把一次雨夜爽约误当成彻底告别。',
            data: {
              character_book: {
                entries: [
                  {
                    uid: 1,
                    key: ['林'],
                    comment: '林的生态与图式',
                    content: '林公开场合极度克制体面，私下却怕被抛弃。',
                  },
                ],
              },
            },
          },
        ],
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_k, txt) => injected.push(txt),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages?.[0]?.content || '';
      if (sys.includes('五层') && (sys.includes('世界书') || sys.includes('角色卡') || sys.includes('画像'))) {
        return makeMockResponse(200, {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  layer1_temperament: { bas: 42, fffs: 68, bis: 78, effortfulControl: 80 },
                  layer2_traits: { hexaco: { honestyHumility: 74, emotionality: 66, conscientiousness: 84 } },
                  layer3_adaptations: {
                    attachment: { anxiety: 78, avoidance: 62 },
                    capsRules: [
                      {
                        ifCueText: '当众被取消约定或冷落',
                        cueTags: ['rejection', 'public_criticism'],
                        thenBehaviorText: '表面语气平稳保持体面，问对方能否稍后私下谈',
                        weight: 85,
                        threshold: 55,
                      },
                    ],
                    schemas: [
                      {
                        schemaType: '抛弃/不稳定',
                        coreBeliefText: '亲近的人终究会在关键时刻转身离开',
                        cueTags: ['rejection'],
                        activation: 45,
                      },
                    ],
                    grossRegulation: { preferredStage: 'response_suppression' },
                    vaillantDefenses: { primaryLevel: 'neurotic', mechanisms: ['理智化', '压抑'] },
                  },
                  layer4_narrative: {
                    sequenceTone: 'contamination',
                    themeFocus: 'communion',
                    nuclearScenes: [
                      {
                        type: 'turning_point',
                        title: '雨夜失约',
                        narrativeText: '曾把一次临时爽约误当成彻底告别。',
                        triggerKeywords: ['取消', '约定', '失约'],
                      },
                    ],
                  },
                  lots: {
                    records: [
                      { source: 'S', reporter: '林', construct: '冷静克制', score: 88, text: '我只是公事公办核对安排' },
                      { source: 'O', reporter: '同僚', construct: '冷静克制', score: 38, text: '指节发白攥紧杯子，语速发紧' },
                    ],
                  },
                }),
              },
            },
          ],
        });
      }

      return makeMockResponse(200, {
        choices: [
          {
            message: {
              content: `<think>评估事件线索</think>\`\`\`json
              {
                "updates": [
                  {
                    "characterKey": "林",
                    "summary": "在同僚面前被取消约定，归属受挫并激活不信任与抛弃图式",
                    "cues": [
                      { "type": "rejection", "intensity": 0.85, "text": "当众取消约定" },
                      { "type": "relatedness_thwart", "intensity": 0.8, "text": "感到被忽视" }
                    ],
                    "lotsRecords": [
                      { "source": "O", "reporter": "同僚", "construct": "冷静克制", "score": 32, "text": "杯壁被捏得咯吱响" }
                    ]
                  }
                ]
              }\`\`\``,
            },
          },
        ],
      });
    };

    await updateSettings(
      createDefaultSettings({
        api: { baseUrl: 'https://mock.atlas/v1', apiKey: 'sk-test', model: 'atlas-mini' },
      }),
    );

    // 1) 悬浮图标默认开启（明显高对比度 SVG 球），且初始加载后名录必须完全为空（绝不读取角色卡）！
    expect(createDefaultSettings().showFloatingHud).toBe(true);
    await initPsycheAtlas();
    await waitForAtlasQueue();
    const chatKey = getCurrentChatKey();
    expect(await listAllCharacters(chatKey)).toHaveLength(0);

    // 2) 手动录入出场人物并仅通过世界书抽取五层画像
    await ensureCharacterProfile('林', '林', { readWorldInfo: true });
    const lin = await getCharacterProfile('林', { chatKey });
    expect(lin.layer1_temperament.bis).toBe(78);
    expect(lin.layer2_traits.hexaco.honestyHumility).toBe(74);
    expect(lin.layer4_narrative.sequenceTone).toBe('contamination');

    // 3) 写入自定义表达底色，验证记录的内容在每一次消息发出时都随 psycheAtlasIntercept 注入并影响输出
    await updateCharacterFromUI('林', (d) => {
      d.layer2_traits.traitExpressionNotes = '紧张时会不自觉整理袖口';
      return d;
    });
    mockChat.push({ is_user: true, name: 'User', mes: '抱歉林，今晚的约定我临时取消了，同僚们都在看着呢。' });
    await psycheAtlasIntercept(mockChat, 4096, () => {}, 'normal');
    const prompt1 = injected[injected.length - 1];
    expect(prompt1.length).toBeGreaterThan(30);
    expect(prompt1.length).toBeLessThanOrEqual(1350);
    expect(prompt1).toContain('林');
    expect(prompt1).toContain('整理袖口');

    // 4) 单路径锁定 tension = 42，回复落地后跑 AI 评估：tension 严格保持 42，其余未锁定字段正常演化
    await updateCharacterFromUI('林', (d) => {
      d.layer3_adaptations.state.tension = 42;
      return d;
    });
    await togglePathLock('林', 'state.tension', true);

    mockChat.push({ is_user: false, name: '林', mes: '没关系，那我们稍后私下再核对时间。' });
    await runPostTurnEvaluation();

    const afterTurn = await getCharacterProfile('林', { chatKey });
    expect(afterTurn.layer3_adaptations.state.tension).toBe(42);
    expect(afterTurn.layer3_adaptations.state.sdt.relatednessFrust).toBeGreaterThan(15);

    // 5) 整角色纯手动锁定 + 立即写入提示词 + 备份导出/导入 + 删除回空名录
    await toggleCharacterManualLock('林', true);
    const promptManual = await applyManualInjectionNow('林');
    expect(promptManual).toContain('林');
    await unlockAllLocks('林');

    await ensureCharacterProfile('苏晚', '苏晚');
    const backup = await exportAllBackup();
    clearMemoryBackend();
    expect(await listAllCharacters(chatKey)).toHaveLength(0);

    const imp = await importAllBackup(backup);
    expect(imp.ok).toBe(true);
    expect(imp.count).toBe(2);

    await deleteCharacterProfile('林');
    await deleteCharacterProfile('苏晚');
    expect(await listAllCharacters(chatKey)).toHaveLength(0);
  });

  it('3. 脱离角色卡的新人物自动识别导入 + 世界书索引诊断 + 跨聊天会话严格隔离', async () => {
    const injected = [];
    const mockChat = [];
    let activeChatId = 'world_story_chat_A';

    // 模拟当前酒馆打开的是一个“世界观卡”，里面完全没有“白露”的角色卡，只有全局世界书里有“白露”条目
    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: activeChatId,
        getCurrentChatId: () => activeChatId,
        name2: '都市物语世界观卡',
        characters: [{ name: '都市物语世界观卡', avatar: 'world_card.png', description: '一个架空现代都市背景。' }],
        world_info: { globalSelect: ['都市人物志'] },
        loadWorldInfo: async (bookName) => {
          if (bookName === '都市人物志') {
            return {
              entries: {
                '0': {
                  uid: 0,
                  key: ['白露', '白医生'],
                  comment: '白露',
                  content: '白露性格温和耐心、诚实公正，非常自律谨慎。她曾经历一次诊所雨夜转折，从此更懂得依靠朋友支持。',
                  disable: false,
                },
              },
            };
          }
          return { entries: {} };
        },
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_k, txt) => injected.push(txt),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ autoEnrollOnChat: true, api: { baseUrl: '', apiKey: '', model: '' } }));
    await initPsycheAtlas();
    const chatKeyA = getCurrentChatKey();
    expect(await listAllCharacters(chatKeyA)).toHaveLength(0);

    // 验证世界书索引诊断接口可观测返回书名与词条数
    const wiReport = await inspectWorldInfo({ characterName: '白露' });
    expect(wiReport.totalEntries).toBe(1);
    expect(wiReport.books[0].name).toBe('都市人物志');
    expect(wiReport.matches).toHaveLength(1);

    // 对话中突然出现新人物“白露”（与当前角色卡毫无关系）
    mockChat.push({ is_user: true, name: 'User', mes: '推开诊所门，我看见白露正在窗边整理病历。' });
    mockChat.push({ is_user: false, name: '都市物语世界观卡', mes: '白露抬起头温和地笑了笑：“这么晚怎么过来了？”' });

    await runPostTurnEvaluation();

    // 验证：自动识别并导入了独立人物“白露”，绝不混入“都市物语世界观卡”，同时从全局世界书比对完善了 HEXACO 与叙事转折！
    const allInA = await listAllCharacters(chatKeyA);
    expect(allInA.map((c) => c.characterName)).toEqual(['白露']);
    const bailu = await getCharacterProfile('白露', { chatKey: chatKeyA });
    expect(bailu.layer2_traits.hexaco.honestyHumility).toBeGreaterThanOrEqual(70);
    expect(bailu.layer2_traits.hexaco.agreeableness).toBeGreaterThanOrEqual(70);
    expect(bailu.layer4_narrative.nuclearScenes.length).toBeGreaterThan(0);

    // 验证下一轮发消息时，“白露”的五层记录内容自动随消息注入影响输出！
    await psycheAtlasIntercept(mockChat, 4096, () => {}, 'normal');
    expect(injected[injected.length - 1]).toContain('白露');

    // 验证跨聊天隔离：切换到聊天 B 后，自动识别新会话且名录为空，绝不串出聊天 A 的人物！
    activeChatId = 'world_story_chat_B';
    await syncCurrentChat();
    const chatKeyB = getCurrentChatKey();
    expect(chatKeyB).not.toBe(chatKeyA);
    expect(getRuntimeSnapshot().chatKey).toBe(chatKeyB);
    expect(await listAllCharacters(chatKeyB)).toHaveLength(0);
  });

  it('4. 过滤非人地点（坊市）+ 清洗前缀（人物详情苏灿灿->苏灿灿）+ 世界书自动填满叙事5P + 不可改性格底色锁 + 心声行动推演', async () => {
    const injected = [];
    const mockChat = [];

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'xianxia_market_chat',
        getCurrentChatId: () => 'xianxia_market_chat',
        name2: '修仙世界观',
        characters: [{ name: '修仙世界观', avatar: 'xianxia.png', description: '修仙背景。' }],
        world_info: { globalSelect: ['修仙设定集'] },
        loadWorldInfo: async () => ({
          entries: {
            '0': {
              uid: 0,
              key: ['坊市'],
              comment: '坊市',
              content: '坊市是青云城最热闹的交易地点，背景繁华，她平时常来这里逛摊位。',
              disable: false,
            },
            '1': {
              uid: 1,
              key: ['苏灿灿'],
              comment: '人物详情：苏灿灿',
              content: '姓名：苏灿灿，性格热情开朗、正直守信，在宗门里很受朋友信任。她曾经历一次秘境遇险转折，从此更懂得守护同伴。',
              disable: false,
            },
          },
        }),
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_k, txt) => injected.push(txt),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ autoEnrollOnChat: true, api: { baseUrl: '', apiKey: '', model: '' } }));
    await initPsycheAtlas();
    const chatKey = getCurrentChatKey();

    mockChat.push({ is_user: true, name: 'User', mes: '我们在坊市门口碰见了苏灿灿。' });
    mockChat.push({ is_user: false, name: '修仙世界观', mes: '苏灿灿在坊市摊位前笑着朝你挥手。' });

    await runPostTurnEvaluation();

    // 1) 严格排除非人地点「坊市」，并剥离「人物详情：」前缀只保留「苏灿灿」
    const names = (await listAllCharacters(chatKey)).map((c) => c.characterName);
    expect(names).toEqual(['苏灿灿']);
    expect(names).not.toContain('坊市');
    expect(names).not.toContain('人物详情苏灿灿');

    // 2) 比对世界书自动填写第4层叙事、第5层生态5P、不可改性格底色以及心声行动
    const bootRes = await bootstrapCharacter('苏灿灿', true);
    expect(bootRes.ok).toBe(true);
    const su = await getCharacterProfile('苏灿灿', { chatKey });
    expect(su.layer4_narrative.sequenceTone).not.toBe('unencoded');
    expect(su.layer4_narrative.themeFocus).not.toBe('unencoded');
    expect(su.layer4_narrative.autobiographicalReasoning.length).toBeGreaterThan(5);
    expect(su.layer4_narrative.nuclearScenes.length).toBeGreaterThan(0);
    expect(su.layer5_ecology5p.fiveP.presenting.length).toBeGreaterThan(0);
    expect(su.immutableCore.summary.length).toBeGreaterThan(0);
    expect(su.liveProjection.innerThought.length).toBeGreaterThan(0);
    expect(su.liveProjection.nextBehavior.length).toBeGreaterThan(0);

    // 3) 确定不可更改的性格底色后，再次重读世界书 AI 绝不可再覆盖此栏目
    await confirmImmutableCore('苏灿灿', '热情仗义、嘴快心直、绝不抛弃同伴');
    await bootstrapCharacter('苏灿灿', true);
    const afterReboot = await getCharacterProfile('苏灿灿', { chatKey });
    expect(afterReboot.immutableCore.locked).toBe(true);
    expect(afterReboot.immutableCore.summary).toBe('热情仗义、嘴快心直、绝不抛弃同伴');

    // 4) 手动调整数值自动刷新内心想法，且手动改写后的心声与行为表现直接注入下一轮发送的提示词
    await updateCharacterFromUI(
      '苏灿灿',
      (d) => {
        d.layer3_adaptations.state.tension = 84;
        return d;
      },
      { refreshProjection: true },
    );
    const afterTension = await getCharacterProfile('苏灿灿', { chatKey });
    expect(afterTension.liveProjection.innerThought).toContain('绷得很紧');

    await updateCharacterFromUI(
      '苏灿灿',
      (d) => {
        d.liveProjection = {
          innerThought: '总觉得坊市里有人在暗中盯着我们，得先拉他去茶楼避一避。',
          nextBehavior: '压低声音笑着挽住对方袖子，不动声色往街角茶楼方向带路。',
          updatedAt: Date.now(),
          source: 'manual',
          manualOverride: true,
        };
        return d;
      },
      { refreshProjection: false },
    );
    await psycheAtlasIntercept(mockChat, 4096, () => {}, 'normal');
    const finalPrompt = injected[injected.length - 1];
    expect(finalPrompt).toContain('核心性格底色（不可违背）：热情仗义、嘴快心直、绝不抛弃同伴');
    expect(finalPrompt).toContain('暗中盯着我们');
    expect(finalPrompt).toContain('往街角茶楼方向带路');
  });

  it('5. 多角色同轮分化测试：同一轮对话中不同角色按各自情景独立演化适应机制（依恋/IPC/情绪/心声）', async () => {
    const mockChat = [];
    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'multi_char_scene_chat',
        getCurrentChatId: () => 'multi_char_scene_chat',
        name2: '群像场景',
        characters: [{ name: '群像场景', avatar: 'scene.png', description: '' }],
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: () => {},
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ autoEnrollOnChat: false, api: { baseUrl: '', apiKey: '', model: '' } }));
    await initPsycheAtlas();
    const chatKey = getCurrentChatKey();

    await ensureCharacterProfile('苏灿灿', '苏灿灿');
    await ensureCharacterProfile('陆梦', '陆梦');
    const suBefore = await getCharacterProfile('苏灿灿', { chatKey });
    const luBefore = await getCharacterProfile('陆梦', { chatKey });

    // 同一轮对话里：苏灿灿受到支持与认可，陆梦遭到拒绝与冷落
    mockChat.push({
      is_user: true,
      name: 'User',
      mes: '苏灿灿你做得好，我陪你一起处理这件事。至于陆梦，我拒绝你的提议，别再插手了。',
    });
    await runPostTurnEvaluation();

    const suAfter = await getCharacterProfile('苏灿灿', { chatKey });
    const luAfter = await getCharacterProfile('陆梦', { chatKey });

    // 苏灿灿：正向变化（依恋焦虑下降、IPC友善上升、效价上升）
    expect(suAfter.layer3_adaptations.attachment.anxiety).toBeLessThan(suBefore.layer3_adaptations.attachment.anxiety);
    expect(suAfter.layer3_adaptations.ipc.communion).toBeGreaterThan(suBefore.layer3_adaptations.ipc.communion);
    expect(suAfter.layer3_adaptations.state.valence).toBeGreaterThan(suBefore.layer3_adaptations.state.valence);

    // 陆梦：负向防卫变化（依恋焦虑上升、依恋回避上升、IPC友善下降、张力上升）
    expect(luAfter.layer3_adaptations.attachment.anxiety).toBeGreaterThan(luBefore.layer3_adaptations.attachment.anxiety);
    expect(luAfter.layer3_adaptations.attachment.avoidance).toBeGreaterThan(luBefore.layer3_adaptations.attachment.avoidance);
    expect(luAfter.layer3_adaptations.ipc.communion).toBeLessThan(luBefore.layer3_adaptations.ipc.communion);
    expect(luAfter.layer3_adaptations.state.tension).toBeGreaterThan(luBefore.layer3_adaptations.state.tension);

    // 两者内心想法各不相同
    expect(suAfter.liveProjection.innerThought).not.toBe(luAfter.liveProjection.innerThought);
  });

  it('6. 静态架构守卫：零运行时依赖、全相对 .js 导入、core 零宿主耦合、CSS 全 .pa- 命名空间', () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8'));
    expect(pkg.dependencies).toBeUndefined();
    expect(Object.keys(pkg.devDependencies || {})).toEqual(['vitest']);

    const jsFiles = [resolve(ROOT_DIR, 'boot.js'), resolve(ROOT_DIR, 'index.js')];
    for (const dirName of ['core', 'adapters', 'ui']) {
      const fullDir = resolve(ROOT_DIR, dirName);
      for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
        if (entry.isFile() && extname(entry.name) === '.js') {
          jsFiles.push(resolve(fullDir, entry.name));
        }
      }
    }

    const staticImpRe = /import\s+(?:(?:\*\s+as\s+\w+)|(?:\{[\s\S]*?\})|(?:\w+))\s+from\s+['"]([^'"]+)['"]/g;
    for (const file of jsFiles) {
      const rel = relative(ROOT_DIR, file).replace(/\\/g, '/');
      const raw = readFileSync(file, 'utf8');
      const clean = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

      expect(raw, `${rel} 严禁占位符`).not.toMatch(/\/\/\s*(TODO|FIXME|simplified|implement later)/i);
      expect(clean, `${rel} 严禁构建语法或 script.js 耦合`).not.toMatch(/\?raw|\brequire\s*\(|script\.js/);
      expect(clean, `${rel} 严禁正则后行断言（兼容旧版 Safari/WebView）`).not.toMatch(/\(\?<[=!]/);

      if (rel.startsWith('core/')) {
        expect(raw, `${rel} 严禁宿主引用`).not.toMatch(
          /\b(window|document|indexedDB|IndexedDB|localStorage|SillyTavern|XMLHttpRequest)\b/,
        );
      }

      for (const m of clean.matchAll(staticImpRe)) {
        const spec = m[1];
        expect(spec.startsWith('.'), `${rel} 禁止 npm bare import: ${spec}`).toBe(true);
        expect(spec.endsWith('.js'), `${rel} 导入须带 .js 后缀: ${spec}`).toBe(true);
        expect(existsSync(resolve(dirname(file), spec)), `${rel} 导入文件缺失: ${spec}`).toBe(true);
      }
    }

    const css = readFileSync(resolve(ROOT_DIR, 'style.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@keyframes\s+[\w-]+\s*\{[\s\S]*?\}\s*\}/g, '')
      .replace(/@media[^{]*\{/g, '');
    for (const b of css.matchAll(/([^{}]+)\{/g)) {
      const selGroup = b[1].trim();
      if (!selGroup || /^\d+%$/.test(selGroup)) continue;
      for (const sel of selGroup.split(',').map((s) => s.trim()).filter(Boolean)) {
        expect(sel, `style.css 选择器须带 .pa- 前缀: ${sel}`).toContain('.pa-');
      }
    }
  });

  it('7. AST 级全仓库作用域守卫（no-undef）：杜绝任何未定义变量或函数引用（ReferenceError）', async () => {
    const { parseAst } = await import('rollup/parseAst');
    const GLOBALS = new Set([
      'Array', 'Boolean', 'Date', 'Error', 'EvalError', 'Function', 'Infinity', 'JSON', 'Map', 'Math',
      'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError', 'Reflect', 'RegExp',
      'Set', 'String', 'Symbol', 'SyntaxError', 'TypeError', 'URIError', 'WeakMap', 'WeakSet', 'BigInt',
      'Intl', 'Uint8Array', 'ArrayBuffer', 'DataView', 'Float32Array', 'Int32Array',
      'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
      'structuredClone', 'isNaN', 'isFinite', 'parseFloat', 'parseInt', 'encodeURIComponent',
      'decodeURIComponent', 'encodeURI', 'decodeURI', 'undefined', 'globalThis',
      'window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'indexedDB',
      'IDBKeyRange', 'fetch', 'AbortController', 'AbortSignal', 'URL', 'URLSearchParams', 'Blob',
      'File', 'FileReader', 'Headers', 'Request', 'Response', 'HTMLElement', 'HTMLInputElement',
      'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'Event', 'CustomEvent',
      'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle',
      'confirm', 'alert', 'prompt', 'atob', 'btoa', 'performance',
    ]);

    const jsFiles = [resolve(ROOT_DIR, 'boot.js'), resolve(ROOT_DIR, 'index.js')];
    for (const dirName of ['core', 'adapters', 'ui']) {
      const fullDir = resolve(ROOT_DIR, dirName);
      for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
        if (entry.isFile() && extname(entry.name) === '.js') {
          jsFiles.push(resolve(fullDir, entry.name));
        }
      }
    }

    const collectPattern = (pat, set) => {
      if (!pat) return;
      if (pat.type === 'Identifier') set.add(pat.name);
      else if (pat.type === 'AssignmentPattern') collectPattern(pat.left, set);
      else if (pat.type === 'RestElement') collectPattern(pat.argument, set);
      else if (pat.type === 'ArrayPattern') pat.elements.forEach((e) => collectPattern(e, set));
      else if (pat.type === 'ObjectPattern') {
        pat.properties.forEach((p) => collectPattern(p.type === 'RestElement' ? p.argument : p.value, set));
      }
    };

    const undefHits = [];
    for (const file of jsFiles) {
      const rel = relative(ROOT_DIR, file).replace(/\\/g, '/');
      const code = readFileSync(file, 'utf8');
      const ast = parseAst(code);
      const scopes = [new Set(GLOBALS)];
      const pushScope = () => scopes.push(new Set());
      const popScope = () => scopes.pop();
      const isDefined = (name) => scopes.some((s) => s.has(name));

      const hoistBlock = (stmts, fnScope) => {
        if (!Array.isArray(stmts)) return;
        for (const s of stmts) {
          if (!s) continue;
          if (s.type === 'ImportDeclaration') s.specifiers.forEach((sp) => scopes[0].add(sp.local.name));
          else if (s.type === 'ExportNamedDeclaration' && s.declaration) hoistBlock([s.declaration], fnScope);
          else if (s.type === 'ExportDefaultDeclaration' && s.declaration?.id) scopes[scopes.length - 1].add(s.declaration.id.name);
          else if (s.type === 'FunctionDeclaration' && s.id) scopes[scopes.length - 1].add(s.id.name);
          else if (s.type === 'ClassDeclaration' && s.id) scopes[scopes.length - 1].add(s.id.name);
          else if (s.type === 'VariableDeclaration') {
            const target = s.kind === 'var' ? fnScope : scopes[scopes.length - 1];
            s.declarations.forEach((d) => collectPattern(d.id, target));
          }
        }
      };

      const walk = (node, fnScope) => {
        if (!node || typeof node !== 'object') return;
        switch (node.type) {
          case 'Program':
            hoistBlock(node.body, scopes[0]);
            node.body.forEach((s) => walk(s, scopes[0]));
            return;
          case 'BlockStatement':
            pushScope();
            hoistBlock(node.body, fnScope);
            node.body.forEach((s) => walk(s, fnScope));
            popScope();
            return;
          case 'FunctionDeclaration':
          case 'FunctionExpression':
          case 'ArrowFunctionExpression': {
            pushScope();
            const curFn = scopes[scopes.length - 1];
            if (node.id && node.type === 'FunctionExpression') curFn.add(node.id.name);
            curFn.add('arguments');
            node.params.forEach((p) => { collectPattern(p, curFn); walk(p, curFn); });
            if (node.body.type === 'BlockStatement') {
              hoistBlock(node.body.body, curFn);
              node.body.body.forEach((s) => walk(s, curFn));
            } else {
              walk(node.body, curFn);
            }
            popScope();
            return;
          }
          case 'ForStatement':
          case 'ForInStatement':
          case 'ForOfStatement':
            pushScope();
            if (node.init?.type === 'VariableDeclaration') {
              const t = node.init.kind === 'var' ? fnScope : scopes[scopes.length - 1];
              node.init.declarations.forEach((d) => collectPattern(d.id, t));
            }
            if (node.left?.type === 'VariableDeclaration') {
              const t = node.left.kind === 'var' ? fnScope : scopes[scopes.length - 1];
              node.left.declarations.forEach((d) => collectPattern(d.id, t));
            }
            walk(node.init, fnScope); walk(node.test, fnScope); walk(node.update, fnScope);
            walk(node.left, fnScope); walk(node.right, fnScope); walk(node.body, fnScope);
            popScope();
            return;
          case 'CatchClause':
            pushScope();
            if (node.param) collectPattern(node.param, scopes[scopes.length - 1]);
            walk(node.body, fnScope);
            popScope();
            return;
          case 'VariableDeclarator':
            walk(node.init, fnScope);
            return;
          case 'MemberExpression':
            walk(node.object, fnScope);
            if (node.computed) walk(node.property, fnScope);
            return;
          case 'Property':
          case 'MethodDefinition':
            if (node.computed) walk(node.key, fnScope);
            walk(node.value, fnScope);
            return;
          case 'ImportDeclaration':
          case 'ExportAllDeclaration':
          case 'MetaProperty':
          case 'BreakStatement':
          case 'ContinueStatement':
            return;
          case 'ExportNamedDeclaration':
            walk(node.declaration, fnScope);
            return;
          case 'ExportDefaultDeclaration':
            walk(node.declaration, fnScope);
            return;
          case 'LabeledStatement':
            walk(node.body, fnScope);
            return;
          case 'AssignmentPattern':
            walk(node.right, fnScope);
            return;
          case 'Identifier':
            if (!isDefined(node.name)) {
              const line = code.slice(0, node.start).split('\n').length;
              undefHits.push(`${rel}:${line} -> ${node.name}`);
            }
            return;
          default:
            for (const k of Object.keys(node)) {
              if (k === 'type' || k === 'start' || k === 'end') continue;
              const v = node[k];
              if (Array.isArray(v)) v.forEach((x) => walk(x, fnScope));
              else if (v && typeof v === 'object' && v.type) walk(v, fnScope);
            }
        }
      };
      walk(ast, scopes[0]);
    }
    expect(undefHits, `发现未定义变量/函数: ${undefHits.join(', ')}`).toEqual([]);
  });
});
