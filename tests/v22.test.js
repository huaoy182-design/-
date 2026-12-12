import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { applyFiveLayerBootstrap, isValidPersonalName } from '../core/aiExtractor.js';
import { stepPsycheTurn } from '../core/adaptationEngine.js';
import { normalizeCharacterProfile, createDefaultSettings } from '../core/schema.js';
import { buildDirectorPrompt } from '../core/directorBuilder.js';
import { createAtlasStorage } from '../adapters/storageIdb.js';
import {
  ensureCharacterProfile, togglePathLock, toggleCharacterManualLock, psycheAtlasIntercept,
  runPostTurnEvaluation, resetAtlasRuntimeForTests, getRuntimeSnapshot, updateSettings,
  syncCurrentChat, psycheAtlasController as atlas, updateCharacterFromUI, deleteCharacterProfile,
} from '../index.js';

describe('2.2 · profile, memory and host regression checks', () => {
  const original = globalThis.SillyTavern;
  let host;
  beforeEach(async () => {
    host = {
      chatId: '分支甲',
      chat: [{ name: '旁白', mes: '【陆梦】我陪你去渡口。', send_date: 20 }],
      setExtensionPrompt(key, text) { this.lastPrompt = text; },
    };
    globalThis.SillyTavern = { getContext: () => host };
    await updateSettings(createDefaultSettings({ autoEnrollOnChat: false }));
    await syncCurrentChat();
  });
  afterEach(() => {
    resetAtlasRuntimeForTests();
    if (original === undefined) delete globalThis.SillyTavern;
    else globalThis.SillyTavern = original;
  });

  it.each(['bootstrap', 'projection'])('discards a late %s response after deletion', async (kind) => {
    const originalFetch = globalThis.fetch;
    const requests = [];
    let markStarted;
    const started = new Promise(resolve => { markStarted = resolve; });
    globalThis.fetch = () => new Promise(resolve => {
      requests.push(resolve);
      if (requests.length === (kind === 'bootstrap' ? 2 : 1)) markStarted();
    });
    try {
      await ensureCharacterProfile('陆梦');
      await updateSettings(createDefaultSettings({
        api: { baseUrl: 'https://example.invalid/v1', model: 'test', apiKey: 'test' },
      }));
      const pending = kind === 'bootstrap'
        ? atlas.bootstrapCharacter('陆梦', true, { dialogueExcerpt: '陆梦微微一笑。' })
        : atlas.resynthesizeLiveProjection('陆梦');
      await started;
      await deleteCharacterProfile('陆梦');
      for (const respond of requests) {
        respond(new Response(JSON.stringify({ choices: [{ message: { content: '{"innerThought":"下雨了"}' } }] })));
      }
      expect((await pending).skipped).toBe(true);
      expect(await atlas.getAllCharacters()).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('preserves locked fields during local and AI rebuilds', () => {
    const p = normalizeCharacterProfile({ manualLocks: {
      lockedPaths: ['layer1.bas', 'layer2.honestyHumility', 'state.sdt.autonomySat',
        'layer5.sceneFriction', 'implicitMotives.nPow', 'schwartz.opennessVsConservation'],
    } });
    for (const source of ['local','ai']) {
      const next = applyFiveLayerBootstrap(p, {
        layer1_temperament: { bas: 98, bis: 95 },
        layer2_traits: { hexaco: { honestyHumility: 99 } },
        layer3_adaptations: { state: { sdt: { autonomySat: 95 } }, implicitMotives: { nPow: 85 },
          schwartz: { opennessVsConservation: 78 } },
        layer5_ecology5p: { sceneFriction: 77 },
      }, { source });
      expect(next.layer1_temperament).toMatchObject({ bas: 50, bis: 95 });
      expect(next.layer2_traits.hexaco.honestyHumility).toBe(50);
      expect(next.layer3_adaptations.state.sdt.autonomySat).toBe(55);
      expect(next.layer3_adaptations.implicitMotives.nPow).toBe(50);
      expect(next.layer3_adaptations.schwartz.opennessVsConservation).toBe(0);
      expect(next.layer5_ecology5p.sceneFriction).toBe(p.layer5_ecology5p.sceneFriction);
    }
  });

  it('does not rewrite a fully locked profile on card sync or lore import', async () => {
    await ensureCharacterProfile('陆梦');
    const locked = await toggleCharacterManualLock('陆梦', true);
    host.chat[0].mes += '\n【陆梦】好感度：82 | 信任度：88';
    await psycheAtlasIntercept(host.chat);
    await runPostTurnEvaluation();
    expect((await atlas.bootstrapCharacter('陆梦', true)).skipped).toBe(true);
    expect((await atlas.getAllCharacters())[0]).toEqual(locked);
  });

  it('respects a separate rapport lock when the host supplies affection', async () => {
    await ensureCharacterProfile('陆梦');
    await togglePathLock('陆梦','rapport.intimacy',true);
    host.chat[0].mes += '\n【陆梦】好感度：82 | 信任度：88';
    await psycheAtlasIntercept(host.chat);
    await runPostTurnEvaluation();
    const [p] = await atlas.getAllCharacters();
    expect(p.longTermAffect.affection).toBe(82);
    expect(p.rapport.intimacy).toBe(20);
  });

  it('supports previous evaluators without adding duplicate deltas', () => {
    const p = normalizeCharacterProfile({});
    const rapportDelta = { intimacyDelta: 2, dependenceDelta: -1 };
    const x = stepPsycheTurn(p,{ rapportDelta }).profile;
    expect(x.rapport).toMatchObject({ intimacy: 22, dependence: 19 });
    const y = stepPsycheTurn(p,{ rapportDelta, longTermDelta: { affectionDelta: 1 } }).profile;
    expect(y.rapport.intimacy).toBe(21);
  });

  it('does not count a manual scan as a turn or require automatic enrollment', async () => {
    const report = await runPostTurnEvaluation({ scanOnly: true });
    expect(report.imported).toEqual(['陆梦']);
    await runPostTurnEvaluation({ scanOnly: true });
    const [p] = await atlas.getAllCharacters();
    expect(p.meta.turnCount).toBe(0);
    expect(p.history).toHaveLength(0);
  });

  it('drops stale displays and host prompts on chat changes, pause and delete', async () => {
    await ensureCharacterProfile('陆梦');
    await psycheAtlasIntercept(host.chat);
    expect(host.lastPrompt).toContain('陆梦');
    host.chatId = '分支乙';
    expect(getRuntimeSnapshot().lastInjectedPrompt).toBe('');
    await syncCurrentChat();
    expect(getRuntimeSnapshot().lastInjectionMeta).toBeNull();
    expect(host.lastPrompt).toBe('');
    host.chatId = '分支甲';
    await psycheAtlasIntercept(host.chat);
    await updateSettings({enabled:false});
    expect(getRuntimeSnapshot().lastLivelinessTrace).toBeNull();
    expect(await atlas.applyManualInjectionNow('陆梦')).toBe('');
    await updateSettings({enabled:true});
    await psycheAtlasIntercept(host.chat);
    await deleteCharacterProfile('陆梦');
    expect(getRuntimeSnapshot().activeCharacterKey).toBeNull();
    expect(host.lastPrompt).toBe('');
  });

  it('skips pending evaluation if its host chat changes while queued', async () => {
    await ensureCharacterProfile('陆梦');
    const change = updateCharacterFromUI('陆梦', async p => { host.chatId='乙'; return p; });
    const queued = runPostTurnEvaluation();
    await change;
    expect((await queued).ok).toBe(false);
    host.chatId='分支甲';
    expect((await atlas.getAllCharacters())[0].meta.turnCount).toBe(0);
  });

  it('avoids a stale active character when the next scene has nobody present', async () => {
    await ensureCharacterProfile('陆梦');
    await psycheAtlasIntercept(host.chat);
    await psycheAtlasIntercept([{mes:'雨停了，渡口已经空无一人。'}]);
    expect(getRuntimeSnapshot().lastInjectionMeta.targets).toEqual([]);
    expect(getRuntimeSnapshot().activeCharacterKey).toBeNull();
    await updateCharacterFromUI('陆梦', d => { d.layer3_adaptations.state.tension=40; });
    expect(host.lastPrompt).toBe('');
  });

  it('matches free-text CAPS, scene triggers and environmental context', () => {
    const p = normalizeCharacterProfile({
      layer3_adaptations: { capsRules: [{ ifCueText:'下雨', thenBehaviorText:'望向窗外', weight:85 }] },
      layer4_narrative: { nuclearScenes: [{ title:'初遇', triggerKeywords:['渡口'] }] },
      layer5_ecology5p: { ecology: { exosystem:'夜间禁航' } },
    });
    const next = stepPsycheTurn(p, { summary:'下雨了' }).profile;
    const prompt = buildDirectorPrompt(next, {recentText:'渡口',maxChars:1700});
    for (const expected of ['望向窗外','初遇','夜间禁航']) expect(prompt).toContain(expected);
    expect(buildDirectorPrompt(next,{maxChars:400})).not.toContain('初遇');
  });

  it('keeps book titles, versions and old metadata labels out of the roster', () => {
    for (const name of ['《渡口》v5.6','世界书v2.1','坊市','人物详情苏灿灿']) expect(isValidPersonalName(name)).toBe(false);
    expect(isValidPersonalName('苏灿灿')).toBe(true);
  });

  it('restores memories and compiled libraries for multiple chats without provider secrets', async () => {
    const db = createAtlasStorage();
    await db.saveSettings({ enabled: false, api: {baseUrl:'https://example.org/private',apiKey:'secret-key',extraHeaders:{key:'secret-header'}}});
    for (const chatKey of ['a','b']) {
      await db.saveChatLiveliness(chatKey, {turnIndex:10,casualMemories:[{text:chatKey}],
        worldPrimitives:[{localizedImpulse: '带路' + chatKey}]});
    }
    const backup = await db.exportAllBackup();
    expect(backup).not.toMatch(/secret-|private|apiKey|extraHeaders/);
    const target = createAtlasStorage();
    await target.saveSettings({api:{apiKey:'keep-me'}});
    expect((await target.importAllBackup(backup)).ok).toBe(true);
    expect((await target.getSettings()).api.apiKey).toBe('keep-me');
    expect((await target.getSettings()).enabled).toBe(false);
    for (const chatKey of ['a','b']) {
      const live = await target.getChatLiveliness(chatKey);
      expect(live.casualMemories[0].text).toBe(chatKey);
      expect(live.worldPrimitives[0].localizedImpulse).toBe('带路' + chatKey);
    }
  });

  it('accepts legacy exports while rejecting malformed and foreign backups', async () => {
    const db = createAtlasStorage();
    expect((await db.importAllBackup('{')).ok).toBe(false);
    expect((await db.importAllBackup('{"app":"other","characters":[]}')).ok).toBe(false);
    const old = {characters: [{characterKey:'陆梦',chatKey:'test'}],settings:{api:{apiKey:'legacy'}}};
    expect((await db.importAllBackup(JSON.stringify(old))).count).toBe(1);
    expect((await db.getSettings()).api.apiKey).toBe('');
    expect(await db.listAllCharacters('test')).toHaveLength(1);
  });
});
