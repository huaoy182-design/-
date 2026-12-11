import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultCharacterProfile, createDefaultSettings, normalizeChatLiveliness } from '../core/schema.js';
import {
  UNIVERSAL_INTIMACY_PRIMITIVES,
  detectSceneContext,
  formatEscapeHatchPrompt,
  selectIntimacyPrimitive,
} from '../core/intimacyPrimitives.js';
import { buildLivelinessTurnPlan } from '../core/livelinessEngine.js';
import { applyLocalizedPrimitives } from '../core/aiExtractor.js';
import { clearMemoryBackend, getCharacterProfile, getChatLiveliness } from '../adapters/storageIdb.js';
import { getCurrentChatKey } from '../adapters/stBridge.js';
import {
  bootstrapCharacter,
  compileChatWorldPrimitives,
  ensureCharacterProfile,
  initPsycheAtlas,
  psycheAtlasIntercept,
  resetAtlasRuntimeForTests,
  updateSettings,
  waitForAtlasQueue,
} from '../index.js';

function makeSeededRng(values) {
  let i = 0;
  return () => {
    const v = values[i % values.length];
    i += 1;
    return v;
  };
}

function makeMockResp(status, body) {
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

describe('PsycheAtlas v1.8 跨世界观亲密行为互动（四层约束 + 本地化编译）验收', () => {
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

  it('1. 通用亲密原语库扩充至 72 条且 100% 去道具化：绝不含现代硬编码物品', () => {
    expect(UNIVERSAL_INTIMACY_PRIMITIVES.length).toBe(72);
    const forbiddenModern = /薯片|手机|微信|平板|电脑|外卖|地铁|短视频|朋友圈/;
    for (const p of UNIVERSAL_INTIMACY_PRIMITIVES) {
      expect(p.impulse, `原语 ${p.id} 不得含现代道具`).not.toMatch(forbiddenModern);
    }
  });

  it('2. 三重场景硬过滤：远程传音屏蔽肢体接触，渡劫高张力（Lv.4~5）熔断日常玩闹仅留危机羁绊', () => {
    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    prof.longTermAffect.affection = 70;
    prof.longTermAffect.trust = 65;
    prof.longTermAffect.desire = 50;
    prof.longTermAffect.dependence = 60;

    // 远程传音场景：必须识别为 xianxia + remote，且抽出的原语绝不能是 face_to_face
    const remoteCtx = detectSceneContext({
      worldText: '青云宗修仙界，灵气充沛，洞府丹炉',
      recentText: '她捏碎传音符隔空传音问道：“你那边可还顺利？”',
      stateTension: 20,
    });
    expect(remoteCtx.worldTag).toBe('xianxia');
    expect(remoteCtx.presence).toBe('remote');
    for (let i = 0; i < 8; i += 1) {
      const picked = selectIntimacyPrimitive(prof, { tag: 'playful', label: '想逗弄' }, remoteCtx, {
        rng: makeSeededRng([i / 10]),
      });
      if (picked) {
        expect(picked.requiredPresence).not.toBe('face_to_face');
      }
    }

    // 渡劫生死斗法场景：必须识别为 Lv.4~5，且只能抽到 high_tension_bond，绝不能出现日常玩闹
    const dangerCtx = detectSceneContext({
      worldText: '青云宗修仙界，飞剑渡劫',
      recentText: '天雷滚滚，渡劫关头对方身受重伤，四周杀意弥漫生死一线！',
      stateTension: 85,
    });
    expect(dangerCtx.tensionLevel).toBeGreaterThanOrEqual(4);
    for (let i = 0; i < 8; i += 1) {
      const picked = selectIntimacyPrimitive(prof, { tag: 'guarded', label: '戒备' }, dangerCtx, {
        rng: makeSeededRng([i / 10]),
      });
      expect(picked).not.toBeNull();
      expect(picked.category).toBe('high_tension_bond');
    }
  });

  it('3. 逃生舱软约束格式完整 + 统一冲动槽在高张力下绝不输出玩闹类冲动', () => {
    const settings = createDefaultSettings();
    const prof = createDefaultCharacterProfile({ characterKey: 'su', characterName: '苏灿灿' });
    prof.longTermAffect.affection = 75;
    prof.layer3_adaptations.state.tension = 86;
    prof.immutableCore = { summary: '嘴硬心软、护短重诺', locked: true, lockedAt: 1 };

    const chatLive = normalizeChatLiveliness({ turnIndex: 5, impulse: { lastTurn: -10 } });
    const plan = buildLivelinessTurnPlan(prof, chatLive, settings, {
      rng: makeSeededRng([0.01, 0.01, 0.01]),
      worldText: '仙侠宗门洞府',
      recentText: '生死斗法，剑拔弩张，渡劫天雷落下！',
    });

    expect(plan.sceneContext.tensionLevel).toBeGreaterThanOrEqual(4);
    if (plan.impulse.triggered) {
      expect(plan.impulse.type).toBe('intimacy_primitive');
      expect(plan.impulse.promptLine).toContain('非强制');
      expect(plan.impulse.promptLine).toContain('一票否决权');
      expect(plan.impulse.promptLine).toContain('直接丢弃此参考');
    }

    // 直接测试逃生舱文案
    const hatch = formatEscapeHatchPrompt(UNIVERSAL_INTIMACY_PRIMITIVES[0], prof, {
      worldLabel: '仙侠/修仙',
      presenceLabel: '面对面',
      tensionLevel: 1,
    });
    expect(hatch).toContain('非强制');
    expect(hatch).toContain('严禁出现违背时代背景');
    expect(hatch).toContain('嘴硬心软、护短重诺');
  });

  it('4. 端到端：聊天级世界观分批一次编译（全角色共享 + 单批失败保留已成功批次 + 无 json_object 阻塞）', async () => {
    const injected = [];
    const mockChat = [{ is_user: true, name: 'User', mes: '我们在洞府里和苏灿灿品茶论道。' }];
    let compileBatchCalls = 0;

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'xianxia_compile_chat',
        getCurrentChatId: () => 'xianxia_compile_chat',
        name2: '仙侠世界',
        characters: [{ name: '仙侠世界', avatar: 'x.png', description: '' }],
        world_info: { globalSelect: ['修仙人物录'] },
        loadWorldInfo: async () => ({
          entries: {
            '0': {
              uid: 0,
              key: ['苏灿灿'],
              comment: '苏灿灿',
              content: '姓名：苏灿灿，青云宗丹修弟子，随身佩玉葫芦与灵果，性格热情机敏、嘴硬心软。',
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

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages?.[0]?.content || '';
      if (sys.includes('本土化表达')) {
        // 确认不再强带 response_format: json_object 导致中转卡死
        expect(body.response_format).toBeUndefined();
        compileBatchCalls += 1;
        // 模拟第 3 批偶发超时/500，验证前 2 批成果依然完整保留！
        if (compileBatchCalls === 3) {
          return makeMockResp(500, { error: 'simulated transient error' });
        }
        const reqItems = JSON.parse(body.messages[1].content).items || [];
        return makeMockResp(200, {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  variants: reqItems.slice(0, 2).map((it) => ({
                    sourceId: it.id,
                    localizedImpulse: `【仙侠本土化】趁他查看丹方，顺手拈走灵果晃了晃（${it.id}）。`,
                  })),
                }),
              },
            },
          ],
        });
      }
      return makeMockResp(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                immutableCore: { summary: '热情机敏、嘴硬心软' },
                layer2_traits: { hexaco: { extraversion: 78 } },
                layer5_ecology5p: { ecology: { microsystem: '青云宗丹峰洞府' } },
              }),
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
    await initPsycheAtlas();
    const chatKey = getCurrentChatKey();

    await ensureCharacterProfile('苏灿灿', '苏灿灿', { readWorldInfo: false });
    await ensureCharacterProfile('陆梦', '陆梦', { readWorldInfo: false });

    // 设置页一键为当前聊天编译一次（3 个轻量小批次）
    const res = await compileChatWorldPrimitives();
    expect(res.ok).toBe(true);
    expect(res.worldTag).toBe('xianxia');
    expect(res.count).toBe(4); // 第1、2批各2条成功，第3批失败自动保留成功条目
    expect(compileBatchCalls).toBe(3);

    // 验证全聊天所有角色（苏灿灿 + 陆梦）均可直接共享这份已编译的世界观互动库
    const cl = await getChatLiveliness(chatKey);
    expect(cl.worldPrimitives.length).toBe(4);

    const lu = await getCharacterProfile('陆梦', { chatKey });
    lu.longTermAffect.affection = 60;
    const pickedForLu = selectIntimacyPrimitive(
      lu,
      { tag: 'playful', label: '想逗弄' },
      { worldTag: 'xianxia', presence: 'face_to_face', tensionLevel: 1 },
      { rng: makeSeededRng([0.1]), chatWorldPrimitives: cl.worldPrimitives },
    );
    expect(pickedForLu.isLocalized).toBe(true);
    expect(pickedForLu.impulse).toContain('灵果');

    // 验证 applyLocalizedPrimitives 过滤非法 sourceId
    const badApplied = applyLocalizedPrimitives(lu, { variants: [{ sourceId: 'unknown', localizedImpulse: 'xxx' }] });
    expect(badApplied.count).toBe(0);

    // 验证 intercept 正常注入不报错
    await psycheAtlasIntercept(mockChat, 4096, () => {}, 'normal');
    expect(injected[injected.length - 1]).toContain('苏灿灿');
    await bootstrapCharacter('苏灿灿', true);
    await waitForAtlasQueue();
  });
});
