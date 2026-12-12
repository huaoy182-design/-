import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { normalizeCharacterProfile, createDefaultSettings } from '../core/schema.js';
import { relationshipRule } from '../core/relationshipRules.js';
import { listCardFields, setManualAffect } from '../core/cardFields.js';
import { syncLongTermAffectFromSources as sync, evolveAutonomousLongTermAffect as evolve } from '../core/affectSyncEngine.js';
import { buildLiveProjectionPrompt } from '../core/aiExtractor.js';
import { buildDirectorPrompt, synthesizeLiveProjection } from '../core/directorBuilder.js';
import { initPsycheAtlas, psycheAtlasController as atlas, resetAtlasRuntimeForTests, psycheAtlasIntercept } from '../index.js';

const make = (affection = 20, trust = 20) => normalizeCharacterProfile({
  characterName: '白露', characterKey: '白露', longTermAffect: { affection, trust },
});
describe('relationship rules', () => {
  it.each([[0,'明显疏远'],[10,'保持分寸'],[30,'友好试探'],[55,'愿意靠近'],[75,'明显偏爱'],[95,'格外珍视'],[100,'格外珍视']])(
    'translates %s into the current turn', (value, stage) => {
      const p = make(value);
      expect(relationshipRule(p).stage).toBe(stage);
      expect(buildDirectorPrompt(p)).toContain(stage);
      expect(synthesizeLiveProjection(p).nextBehavior).toContain(relationshipRule(p).action);
    });
  it('retains care, boundaries and personality together under pressure', () => {
    const p = make(100);
    p.layer2_traits.hexaco.extraversion = 18;
    expect(relationshipRule(p).full).toContain('嘴硬');
    p.layer3_adaptations.state.tension = 96;
    p.immutableCore.summary = '话少'.repeat(350);
    p.layer3_adaptations.capsRules = [{ active:true, thenBehaviorText:'沉默'.repeat(300) }];
    const block = buildDirectorPrompt(p,{maxChars:199});
    expect(block.length).toBeLessThanOrEqual(199);
    expect(block).toContain('安危');
    expect(block).toContain('暂不交底');
    const warm = make(100,95);
    expect(buildDirectorPrompt(warm)).toContain('坦白真实顾虑');
    expect(buildLiveProjectionPrompt(warm,[])[1].content).toContain('格外珍视');
  });
  it('distinguishes the other three axes and respects a missing bound source', () => {
    const p = make(100,90);
    Object.assign(p.longTermAffect, { dependence:90, desire:97, submission:80 });
    const rule = relationshipRule(p).full;
    for (const s of ['下次联系','多相处','先决定']) expect(rule).toContain(s);
    p.longTermAffect.syncMeta.trust.policy = 'bound';
    p.longTermAffect.syncMeta.trust.binding = 'missing';
    p.longTermAffect = sync(p).longTermAffect;
    expect(p.longTermAffect.syncMeta.trust.mode).toBe('waiting');
    expect(evolve(p,[],{trustDelta:2}).trust).toBe(90);
  });
});

describe('card source resolution', () => {
  it('reads nested arrays, tuples and JSON without confusing similar names, maxima or other relationships', () => {
    const hostVariables = { stat_data: JSON.stringify({ 人物:[
      {姓名:'小白露',好感:99}, {姓名:'白露', 好感上限:100, 好感度:[36,'说明'], 关系:{林夏:{信任:90}},
        依赖:{当前值:5,上限:10}, 对玩家:{信任:'3/10'}, 欲望:'23%' },
    ]}) };
    const lt = sync(make(),{hostVariables}).longTermAffect;
    expect(lt).toMatchObject({affection:36, dependence:50, trust:30, desire:23});
    expect(lt.syncMeta.affection.sourcePath).toContain('好感度');
  });
  it('extracts only named status panels and ignores user input and hidden reasoning', () => {
    const recentMessages = [{role:'assistant',content:'<think>【白露】好感度：100</think>\n【小白露】好感度：64 【白露】**好感度**：7/10 【陆梦】信任度：99'},
      {role:'user',content:'【白露】好感度：2'}];
    expect(sync(make(),{recentMessages}).longTermAffect).toMatchObject({affection:70, trust:20});
  });
  it('handles cycles and filters credentials', () => {
    const root = { 白露:{好感:0, token:7, API_KEY:2} };
    root.self = root;
    expect(listCardFields('白露',root).map(f => f.raw)).toEqual([0]);
  });
});

describe('host integration', () => {
  const initial = [globalThis.SillyTavern,globalThis.TavernHelper,globalThis.Mvu];
  let host, message, data;
  const manual = v => atlas.updateCharacterFromUI('白露', p => setManualAffect(p,'affection',v), { refreshProjection:true });
  const get = async () => (await atlas.getAllCharacters()).find(p=>p.characterName==='白露');
  beforeEach(async () => {
    message = { name:'白露', mes:'白露点点头，朝你走来。\n【白露】好感：33', send_date:123 };
    host = {chatId:'渡口',name2:'白露',chat:[message],setExtensionPrompt(key,text){this.prompt=text;}};
    globalThis.SillyTavern = {getContext:()=>host};
    data = {stat_data:{白露:{好感度:43,好感上限:100,信任度:28},陆梦:{好感度:13}}};
    globalThis.TavernHelper = {
      getVariables: opts => opts.type === 'message' ? data : {},
      updateVariablesWith: fn => { data = fn(data); },
    };
    await atlas.updateSettings(createDefaultSettings({ autoEnrollOnChat:false }));
    await atlas.syncCurrentChat();
    await atlas.ensureCharacterProfile('白露');
  });
  afterEach(() => {
    resetAtlasRuntimeForTests();
    vi.useRealTimers();
    ['SillyTavern','TavernHelper','Mvu'].forEach((k,i) => {
      if (initial[i] === undefined) delete globalThis[k];
      else globalThis[k] = initial[i];
    });
  });
  it('changes the prompt immediately, survives evaluation and follows new card values upon release', async () => {
    await psycheAtlasIntercept(host.chat);
    expect(host.prompt).toContain('好感43');
    await manual(100);
    expect(host.prompt).toContain('格外珍视');
    data.stat_data.白露.好感度 = 17;
    await psycheAtlasIntercept(host.chat);
    await atlas.runPostTurnEvaluation();
    const p = await get();
    expect(p.longTermAffect.affection).toBe(100);
    expect(p.rapport.intimacy).toBe(100);
    expect(p.longTermAffect.syncMeta.affection).toMatchObject({mode:'manual',cardValue:17});
    expect(host.prompt).toContain('优先照顾');
    await atlas.syncCardAffect('白露',{axis:'affection',policy:'auto'});
    expect(host.prompt).toContain('好感17');
    expect((await get()).longTermAffect.affection).toBe(17);
  });
  it('re-reads asynchronously supplied MVU data after a user turn, prioritizing it over chat variables', async () => {
    delete globalThis.TavernHelper;
    host.chatMetadata = {variables:{白露:{好感:11}}};
    host.chat.push({is_user:true,mes:'一起去吧'});
    globalThis.Mvu = { getMvuData:async opts => opts.message_id===0 ? {stat_data:{好感度:71}} : {} };
    await psycheAtlasIntercept(host.chat);
    expect((await get()).longTermAffect.affection).toBe(71);
    host.groupId = '群';
    await atlas.syncCurrentChat();
    await atlas.ensureCharacterProfile('白露');
    expect((await atlas.syncCardAffect('白露')).profile.longTermAffect.affection).toBe(11);
  });
  it('follows the active swipe and binds a custom scale, ignoring unrelated paths', async () => {
    delete globalThis.TavernHelper;
    message.variables = [{白露:{好感:1}},{白露:{好感:84,好意:5}}];
    message.swipe_id = 1;
    const r = await atlas.syncCardAffect('白露');
    expect(r.profile.longTermAffect.affection).toBe(84);
    const binding = r.candidates.find(c=>c.rawKey==='好意').id;
    await atlas.syncCardAffect('白露',{axis:'affection',policy:'bound',binding,scaleMin:-10,scaleMax:10});
    expect((await get()).longTermAffect.affection).toBe(75);
    message.swipe_id = 0;
    await psycheAtlasIntercept(host.chat);
    expect((await get()).longTermAffect.syncMeta.affection.mode).toBe('waiting');
    expect((await get()).longTermAffect.affection).toBe(75);
    await atlas.syncCardAffect('白露',{axis:'affection',policy:'local'});
    expect((await get()).longTermAffect.syncMeta.affection.mode).toBe('autonomous');
  });
  it('can write one verified number after confirmation, never silently or over changed data', async () => {
    const r = await atlas.syncCardAffect('白露');
    const field = r.candidates.find(c => c.matched && c.rawKey === '好感度');
    await manual(100);
    const write = ok => atlas.writeCardAffect('白露','affection',field,()=>ok);
    expect((await write(false)).ok).toBe(false);
    expect(data.stat_data.白露.好感度).toBe(43);
    data.stat_data.白露.好感度 = 55;
    await expect(write(true)).rejects.toThrow();
    data.stat_data.白露.好感度 = 43;
    expect((await write(true)).ok).toBe(true);
    expect(data.stat_data).toEqual({白露:{好感度:100,好感上限:100,信任度:28},陆梦:{好感度:13}});
  });
  it('rejects a write when a swipe changed even if its numeric value is identical', async () => {
    message.swipe_id = 0;
    const r = await atlas.syncCardAffect('白露');
    const field = r.candidates.find(c => c.matched && c.rawKey === '好感度');
    await manual(100);
    message.swipe_id = 1;
    await expect(atlas.writeCardAffect('白露','affection',field,()=>true)).rejects.toThrow();
    expect(data.stat_data.白露.好感度).toBe(43);
  });
  it('re-reads a late update without counting another story turn', async () => {
    const listeners = {};
    host.eventSource = { on(event, cb) { listeners[event] = cb; }, off() {} };
    vi.useFakeTimers();
    await initPsycheAtlas();
    await psycheAtlasIntercept(host.chat);
    data.stat_data.白露.好感度 = 100;
    listeners.mag_variable_update_ended();
    await vi.advanceTimersByTimeAsync(150);
    const profile = await get();
    expect(profile.longTermAffect.affection).toBe(100);
    expect(profile.meta.turnCount).toBe(0);
    expect(host.prompt).toContain('格外珍视');
  });
  it('keeps both participants when the secondary character is edited', async () => {
    await atlas.ensureCharacterProfile('陆梦');
    host.chat.push({is_user:true,mes:'陆梦和白露，和我一起走吧。'});
    await atlas.updateSettings(createDefaultSettings({autoEnrollOnChat:false,maxPromptChars:400}));
    await psycheAtlasIntercept(host.chat);
    const second = atlas.getRuntimeSnapshot().lastInjectionMeta.targets[1];
    await atlas.updateCharacterFromUI(second,p => setManualAffect(p,'affection',100));
    expect(host.prompt.length).toBeLessThanOrEqual(400);
    for (const s of ['陆梦','白露','格外珍视']) expect(host.prompt).toContain(s);
    await atlas.deleteCharacterProfile(second);
    expect(host.prompt).toBe('');
  });
});
