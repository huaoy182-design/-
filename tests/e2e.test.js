import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultCharacterState, createDefaultSettings } from '../core/schema.js';
import {
  clearMemoryBackend,
  exportAllBackup,
  getCharacterState,
  importAllBackup,
  listAllCharacters,
  saveCharacterState,
} from '../adapters/storageIdb.js';
import { callPulseLLM, fetchAvailableModels, testPulseApiConnection } from '../adapters/apiClient.js';
import {
  applyManualInjectionNow,
  deleteCharacterProfile,
  enrollCurrentCharacter,
  ensureCharacterProfile,
  getRuntimeSnapshot,
  humanPulseIntercept,
  initHumanPulse,
  resetPulseRuntimeForTests,
  runAutoTuneForRecentChat,
  setCharacterAffectValue,
  simulateSeparationHours,
  toggleAffectKeyLock,
  toggleCharacterManualMode,
  unlockAllAffectKeys,
  updateSettings,
  waitForPulseQueue,
} from '../index.js';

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

describe('HumanPulse 端到端全链路与静态架构守卫验收', () => {
  const origST = globalThis.SillyTavern;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    resetPulseRuntimeForTests();
    clearMemoryBackend();
    if (origST === undefined) delete globalThis.SillyTavern;
    else globalThis.SillyTavern = origST;
    if (origFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = origFetch;
  });

  it('1. 单主力 API 支持 /models 自动索引可用模型、json_object 兼容回退、429 自动重试与中文错误诊断', async () => {
    const settings = createDefaultSettings({
      api: {
        baseUrl: 'https://relay.pulse.local/v1///',
        apiKey: 'sk-pulse-key',
        model: 'gemini-2.5-flash',
      },
    });

    const modelsRes = await fetchAvailableModels(settings, {
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://relay.pulse.local/v1/models');
        expect(init.headers.Authorization).toBe('Bearer sk-pulse-key');
        return makeMockResponse(200, {
          data: [{ id: 'gpt-4o-mini' }, { id: 'gemini-2.5-flash' }, { id: 'gpt-4o-mini' }],
        });
      },
    });
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models).toEqual(['gemini-2.5-flash', 'gpt-4o-mini']);

    let calls = 0;
    const chatRes = await callPulseLLM(
      settings,
      [{ role: 'user', content: 'ping' }],
      {
        fetchImpl: async (_url, init) => {
          calls += 1;
          const parsed = JSON.parse(init.body);
          if (calls === 1 && parsed.response_format) {
            return makeMockResponse(400, { error: { message: 'response_format unsupported' } });
          }
          if (calls === 2) {
            return makeMockResponse(429, { error: { message: 'rate limit' } });
          }
          return makeMockResponse(200, { choices: [{ message: { content: '{"ok":true}' } }] });
        },
      },
    );
    expect(chatRes.ok).toBe(true);
    expect(calls).toBe(3);

    const probe401 = await testPulseApiConnection(settings, {
      fetchImpl: async () => makeMockResponse(401, { error: { message: 'bad token' } }),
    });
    expect(probe401.ok).toBe(false);
    expect(probe401.message).toContain('HTTP 401');
  });

  it('2. 全链路闭环：新角色世界书建档 -> 分别3天思念爆发注入 -> 每轮对话AI自动为多在场角色调参 -> 整库备份还原', async () => {
    const injected = [];
    const mockChat = [];

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'chat_pulse_e2e',
        name2: '美咲',
        characters: [
          {
            name: '美咲',
            avatar: 'misaki.png',
            description: '外柔内敛的秘书，容易害羞，极度依恋信任的人。雷区：冷暴力。喜好：温牛奶。',
            data: {
              character_book: {
                entries: [{ comment: '美咲作息', content: '美咲习惯晚睡，深夜防备心很低。' }],
              },
            },
          },
        ],
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_key, text) => injected.push(text),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    // 预先创建第二个已有角色“素秋”，测试同一轮对话多角色同时自动调参
    await ensureCharacterProfile('素秋', '素秋');

    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const sys = body.messages?.[0]?.content || '';
      if (
        sys.includes('建档') ||
        sys.includes('初始化') ||
        sys.includes('基底') ||
        sys.includes('起始情绪画像')
      ) {
        return makeMockResponse(200, {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  traits: { warmth: 65, reactivity: 48, dominance: 20, guard: 60, empathy: 82, expressiveness: 30, attachment: 85 },
                  profile: {
                    speechStyle: '轻柔小心翼翼，害羞时会结巴停顿',
                    landmines: ['冷暴力'],
                    soothers: ['温牛奶'],
                    sleepSchedule: { lateNightStartHour: 23, lateNightEndHour: 5 },
                  },
                  initialAffect: { intimacy: 76, trust: 72 },
                }),
              },
            },
          ],
        });
      }

      // 多角色每轮自动调参返回（故意给夸张的 99 害羞验证防极端护栏不会单轮跳到 99！）
      return makeMockResponse(200, {
        choices: [
          {
            message: {
              content: `<think>评估在场角色美咲和素秋</think>\`\`\`json
              {
                "updates": [
                  {
                    "characterKey": "misaki.png",
                    "reason": "重逢被温柔抱住但听到走廊脚步声瞬间羞窘",
                    "isSincereComfort": true,
                    "deltas": { "shame": 95, "arousal": 18, "valence": 15, "vulnerability": 14 }
                  },
                  {
                    "characterKey": "素秋",
                    "reason": "久别重逢见到美咲心情愉悦放松",
                    "deltas": { "valence": 12, "arousal": 8 }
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
        api: { baseUrl: 'https://mock.pulse/v1', apiKey: 'sk-test', model: 'pulse-mini' },
      }),
    );

    await initHumanPulse();
    await waitForPulseQueue();

    // 初始加载时绝不擅自预建当前聊天角色（此时只存在我们显式提前建档的“素秋”，美咲尚未录入）
    expect((await listAllCharacters()).map((c) => c.characterKey)).toEqual(['素秋']);

    // 用户点击「一键录入当前聊天角色」后，自动读取角色卡与世界书建档
    const enrolled = await enrollCurrentCharacter({ readWorldInfo: true });
    expect(enrolled.ok).toBe(true);
    await waitForPulseQueue();

    const afterBoot = await getCharacterState('misaki.png');
    expect(afterBoot.traits.attachment).toBe(85);
    expect(afterBoot.affect.intimacy).toBe(76);

    // 模拟分别 72 小时攒满思念 -> 调用拦截器验证极端/高思念导演指令注入
    const sepState = await simulateSeparationHours('misaki.png', 72);
    expect(sepState.affect.longing).toBeGreaterThan(68);

    mockChat.push({ is_user: true, name: 'User', mes: '美咲，好久不见，素秋也在走廊外等你呢。' });
    await humanPulseIntercept(mockChat, 4096, () => {}, 'normal');
    expect(injected.length).toBeGreaterThan(0);
    const latestPrompt = injected[injected.length - 1];
    expect(latestPrompt).toContain('美咲');
    expect(latestPrompt).toContain('思念');

    // 模拟角色回复落地，触发多角色 AI 自动调参
    mockChat.push({ is_user: false, name: '美咲', mes: '你、你怎么才回来……外面是不是素秋的脚步声？' });
    await runAutoTuneForRecentChat();

    const tunedMisaki = await getCharacterState('misaki.png');
    const tunedSuqiu = await getCharacterState('素秋');

    // 害羞从 5 单轮增加了，但被防极端护栏严格钳制（绝不会一步跳到 >=85！）
    expect(tunedMisaki.affect.shame).toBeGreaterThan(15);
    expect(tunedMisaki.affect.shame).toBeLessThan(40);
    // 重逢后思念值已平滑释放回落一部分
    expect(tunedMisaki.affect.longing).toBeLessThan(sepState.affect.longing);
    expect(tunedMisaki.history.some((h) => h.reason.includes('走廊脚步声'))).toBe(true);

    // 同场第二角色“素秋”也同步被自动调参并记录了脉搏历史！
    expect(tunedSuqiu.affect.valence).toBeGreaterThan(0);
    expect(tunedSuqiu.history.length).toBeGreaterThan(0);

    // 整库导出 -> 清空 -> 导入还原验证
    const backupJson = await exportAllBackup();
    clearMemoryBackend();
    expect(await listAllCharacters()).toHaveLength(0);

    const imp = await importAllBackup(backupJson);
    expect(imp.ok).toBe(true);
    expect(imp.count).toBe(2);
    expect((await getCharacterState('misaki.png')).traits.attachment).toBe(85);
    expect(getRuntimeSnapshot().settings.enabled).toBe(true);
  });

  it('3. 手动调参与双级锁定：精确手输/微调即时生效、单项🔒锁定防AI与时间覆盖、整角色纯手动控场模式', async () => {
    const injected = [];
    const mockChat = [
      { is_user: true, name: 'User', mes: '美咲，别害羞了，素秋刚给你倒了杯热茶。' },
      { is_user: false, name: '美咲', mes: '谢、谢谢……' },
    ];

    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        chatId: 'chat_manual_test',
        name2: '美咲',
        characters: [{ name: '美咲', avatar: 'misaki.png', description: '' }],
        chat: mockChat,
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (_key, text) => injected.push(text),
        event_types: {},
        eventSource: { on() {}, off() {} },
      }),
    };

    await updateSettings(createDefaultSettings({ autoBootstrapFromWorldInfo: false }));
    await initHumanPulse();
    // 初始安装未录入任何角色前，名录完全为空
    expect(await listAllCharacters()).toHaveLength(0);

    // 显式录入美咲与素秋
    await enrollCurrentCharacter({ readWorldInfo: false });
    await ensureCharacterProfile('素秋', '素秋');
    expect(await listAllCharacters()).toHaveLength(2);

    // 1) 手动直接将亲密度调到 88、害羞调到 91 并单项锁定害羞（验证不受单轮步长限制，且立即同步亲密期与注入块）
    const afterIntimacy = await setCharacterAffectValue('misaki.png', 'intimacy', 88, { recordLog: true });
    expect(afterIntimacy.relationshipStage).toBe('intimate');
    const afterShame = await setCharacterAffectValue('misaki.png', 'shame', 91, {
      pinLock: true,
      recordLog: true,
    });
    expect(afterShame.affect.shame).toBe(91);
    expect(afterShame.manualLocks.lockedAffectKeys).toContain('shame');
    expect(injected[injected.length - 1]).toContain('91');

    // 2) 发送下一句触发 humanPulseIntercept + AI 自动调参（AI 试图把害羞降掉 -20、愉悦 +10）
    globalThis.fetch = async () =>
      makeMockResponse(200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                updates: [
                  { characterKey: 'misaki.png', reason: '试图降低害羞并提升愉悦', deltas: { shame: -20, valence: 10 } },
                  { characterKey: '素秋', reason: '微笑回应', deltas: { valence: 9 } },
                ],
              }),
            },
          },
        ],
      });
    await updateSettings(
      createDefaultSettings({
        autoBootstrapFromWorldInfo: false,
        api: { baseUrl: 'https://mock.pulse/v1', apiKey: 'sk-test', model: 'pulse-mini' },
      }),
    );

    await humanPulseIntercept(mockChat, 4096, () => {}, 'normal');
    await runAutoTuneForRecentChat();

    const afterAiWithPin = await getCharacterState('misaki.png');
    // 被单项🔒锁定的害羞严格保持手动设定的 91 点，而未锁定的愉悦度正常随 AI 演化！
    expect(afterAiWithPin.affect.shame).toBe(91);
    expect(afterAiWithPin.affect.valence).toBeGreaterThan(0);

    // 3) 开启美咲「整角色纯手动控场锁定」，手动设怒气 89，再跑 AI 自动调参：美咲所有参数冻结不变，同场素秋仍自动演化
    await toggleCharacterManualMode('misaki.png', true);
    await setCharacterAffectValue('misaki.png', 'anger', 89);
    const valenceBefore = (await getCharacterState('misaki.png')).affect.valence;
    const suqiuBefore = (await getCharacterState('素秋')).affect.valence;

    await runAutoTuneForRecentChat();
    const lockedMisaki = await getCharacterState('misaki.png');
    const unlockedSuqiu = await getCharacterState('素秋');
    expect(lockedMisaki.affect.anger).toBe(89);
    expect(lockedMisaki.affect.valence).toBe(valenceBefore);
    expect(unlockedSuqiu.affect.valence).toBeGreaterThan(suqiuBefore);

    // 4) 一键解除全部锁定并手动立即写入提示词
    await unlockAllAffectKeys('misaki.png');
    await toggleAffectKeyLock('misaki.png', 'anger', false);
    const unlocked = await getCharacterState('misaki.png');
    expect(unlocked.manualLocks.characterLocked).toBe(false);
    expect(unlocked.manualLocks.lockedAffectKeys).toHaveLength(0);
    const promptNow = await applyManualInjectionNow('misaki.png');
    expect(promptNow).toContain('89');

    // 5) 移除角色后可回到空名录
    await deleteCharacterProfile('misaki.png');
    await deleteCharacterProfile('素秋');
    expect(await listAllCharacters()).toHaveLength(0);
  });

  it('4. 静态架构守卫：零运行时依赖、全相对 .js 导入、core 零宿主依赖、CSS 全 .hp- 命名空间隔离', () => {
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
        expect(sel, `style.css 选择器须带 .hp- 前缀: ${sel}`).toContain('.hp-');
      }
    }
  });
});
