import { describe,it,expect,beforeEach,afterEach } from 'vitest';
import { normalizeCharacterProfile, normalizeChatLiveliness, createDefaultSettings } from '../core/schema.js';
import { rememberTurn, pickFollowUp } from '../core/conversationMemory.js';
import { withAddresses } from '../core/addressBook.js';
import { buildLivelinessTurnPlan } from '../core/livelinessEngine.js';
import { narrativeChange, syncLongTermAffectFromSources } from '../core/affectSyncEngine.js';
import { psycheAtlasController as atlas, psycheAtlasIntercept, resetAtlasRuntimeForTests } from '../index.js';

const profile = () => normalizeCharacterProfile({characterName:'陆梦',characterKey:'陆梦',chatKey:'渡口'});
const input = {text:'我答应今晚八点陪你去看星星。',sourceId:'a',owners:['陆梦'],now:100000};
const recall = (live,topic='') => pickFollowUp(live,'陆梦',{topic,sourceId:'next'},4);

describe('2.4 · reminders, commitments and terms',()=>{
  it('recalls an earlier preference on topic, with speaker ownership and cooldown',()=>{
    const live=rememberTurn({}, {...input,text:'我喜欢喝桂花茶。'});
    const options={topic:'我们去找桂花茶吧',sourceId:'b'};
    expect(pickFollowUp(live,'陆梦',options,1)).toBeNull();
    expect(pickFollowUp(live,'白露',options,5)).toBeNull();
    expect(recall(live,'电影')).toBeNull();
    expect(recall(live,'今天想喝点什么？').line).toContain('桂花茶');
    expect(recall(live,options.topic).line).toContain('桂花茶');
    live.casualMemories[0].lastRecallTurn=3;
    expect(recall(live,options.topic)).toBeNull();
  });
  it('separates narrative and real time, never counting a swipe twice',()=>{
    const live=rememberTurn({},input);
    const nowMs=live.casualMemories[0].dueAt+1000;
    expect(pickFollowUp(live,'陆梦',{nowMs},4)).toBeNull();
    expect(pickFollowUp(live,'陆梦',{nowMs,realTime:true},4).line).toContain('原因');
    const later=rememberTurn(live,{...input,text:'第二天，我想聊聊天',sourceId:'b'});
    expect(recall(later).line).toContain('原因');
    const p=profile();
    const plan=buildLivelinessTurnPlan(p,later,createDefaultSettings(),{sourceId:'b'});
    expect(plan.impulse.type).toBe('casual_recall');
    expect(plan.nextChatLiveliness.casualMemories[0].status).toBe('asked');
    expect(recall(plan.nextChatLiveliness)).toBeNull();
    p.layer3_adaptations.state.tension=90;
    expect(buildLivelinessTurnPlan(p,later,createDefaultSettings()).impulse.type).not.toBe('casual_recall');
  });
  it.each([['我如约来陪你看星星了','done'],['今晚看星星的约定取消','cancelled'],['改到明晚八点再去看星星','open']])('handles %s',(text,status)=>{
    const live=rememberTurn(rememberTurn({},input),{...input,sourceId:'b',text});
    expect(live.casualMemories[0].status).toBe(status);
    expect(recall(live)).toBeNull();
  });
  it('keeps a deleted memory deleted on repeated evaluation',()=>{
    const live=rememberTurn({},input);
    live.casualMemories=[];
    expect(rememberTurn(live,input).casualMemories).toHaveLength(0);
  });
  it('generates and persists a varied address book, preserving edits and removals',()=>{
    const lore='修真宗门，性格清冷。习惯称呼玩家为「少侠」。';
    const p=withAddresses(profile(),profile(),lore,'苏晚');
    expect(p.rapport.addressLadder.length).toBeGreaterThanOrEqual(24);
    expect(p.rapport.addressLadder[0].term).toBe('少侠');
    p.rapport.removedTerms.push('少侠');
    p.rapport.addressLadder.push({term:'小晚',id:'a'});
    const saved=withAddresses(profile(),normalizeCharacterProfile(p),lore,'苏晚');
    expect(saved.rapport.addressLadder.some(x=>x.term==='少侠')).toBe(false);
    expect(saved.rapport.addressLadder.some(x=>x.id==='a')).toBe(true);
  });
  it('ignores speculation, negation and unrelated actors',()=>{
    for(const s of ['陆梦的好感度没有显著提升','如果陆梦的好感度提升','白露的好感度显著提升'])
      expect(narrativeChange(s,'陆梦',['陆梦','白露'])).toBe(0);
    expect(narrativeChange('陆梦的好感度显著提升','陆梦',['陆梦'])).toBe(8);
  });
  it('tracks explicit deadlines and reschedules without inventing a missed date',()=>{
    const original=rememberTurn({}, {...input,text:'我明天来接你去看星星。'});
    expect(original.casualMemories[0].kind).toBe('promise');
    const advance=text=>rememberTurn(original,{...input,text,sourceId:'b'});
    expect(recall(advance('第二天早上，我睡醒了。'))).toBeNull();
    const arrived=rememberTurn(original,{...input,text:'出发吧。',sourceId:'b',story:'你如约来到了约定的地方。'});
    expect(arrived.casualMemories[0].status).toBe('done');
    expect(recall(advance('已经过了约定的时间。')).line).toContain('原因');
    expect(recall(advance('两天后，我又出现了。')).line).toContain('原因');
    expect(recall(advance('两天后，我们改到周五看星星。'))).toBeNull();
  });
  it('respects opt-outs even with automatic summaries',()=>{
    const live=rememberTurn({}, {...input,text:'不要记，我喜欢喝茶。',summary:'喜欢喝茶'});
    expect(live.casualMemories).toHaveLength(0);
  });
  it('mirrors the original names, order and units',()=>{
    const lt=syncLongTermAffectFromSources(profile(),{recentMessages:[{role:'assistant',content:'【陆梦】心契：7/10 | 信任度：62% | 警惕：5'}]}).longTermAffect;
    expect(lt.cardTemplate.map(f=>[f.label,f.display])).toEqual([['心契','7/10'],['信任度','62%'],['警惕','5']]);
    expect(lt.trust).toBe(62);
    expect(profile().longTermAffect.cardTemplate).toEqual([]);
  });
});

describe('2.4 · host flow',()=>{
  let host;
  const st=globalThis.SillyTavern,fetchOriginal=globalThis.fetch;
  beforeEach(async()=>{
    host={chatId:'渡口',name1:'阿宁',chat:[],setExtensionPrompt(k,text){this.prompt=text;}};
    globalThis.SillyTavern={getContext:()=>host};
    await atlas.updateSettings(createDefaultSettings({autoEnrollOnChat:false}));
    await atlas.syncCurrentChat();
  });
  afterEach(()=>{resetAtlasRuntimeForTests();globalThis.SillyTavern=st;globalThis.fetch=fetchOriginal;});
  const say=(name,mes,is_user=false)=>host.chat.push({name,mes,is_user,send_date:host.chat.length+1});
  const get=async()=>(await atlas.getAllCharacters())[0];
  it('captures short notes even if no character is currently detected',async()=>{
    say('用户','我失眠了',true);say('旁白','夜深了。');
    await atlas.runPostTurnEvaluation();
    expect((await atlas.getChatLiveliness()).casualMemories[0].text).toContain('失眠');
  });
  it('populates the address book through an embedded world book without calling an API',async()=>{
    host.characterId=0;
    host.characters=[{name:'陆梦',data:{character_book:{entries:[
      {id:1,comment:'人物详情：陆梦',keys:['陆梦'],content:'姓名：陆梦。修真宗门的剑客，性格清冷，习惯称呼玩家为「少侠」。'}
    ]}}}];
    await atlas.ensureCharacterProfile('陆梦');
    await atlas.bootstrapCharacter('陆梦',true);
    const terms=(await get()).rapport.addressLadder;
    expect(terms.length).toBeGreaterThanOrEqual(24);
    expect(terms[0].term).toBe('少侠');
  });
  it('asks for an explanation once after a missed appointment',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    say('用户',input.text,true);say('陆梦','说好了，晚上见。');
    await atlas.runPostTurnEvaluation();
    say('用户','第二天，早上好。',true);
    await psycheAtlasIntercept(host.chat);
    expect(host.prompt).toContain('约定跟进');
    expect(host.prompt).toContain('星星');
    await psycheAtlasIntercept(host.chat);
    expect(host.prompt).not.toContain('约定跟进');
  });
  it('never enrolls blocked names from scans or generation, keeps existing records intact',async()=>{
    await atlas.setNameBlocked('陆梦',true);
    await atlas.updateSettings({...atlas.getRuntimeSnapshot().settings,autoEnrollOnChat:true});
    say('旁白','【陆梦】轻声说道：“早安。”');
    await atlas.runPostTurnEvaluation({scanOnly:true});
    await psycheAtlasIntercept(host.chat);
    expect(await atlas.getAllCharacters()).toHaveLength(0);
    await atlas.ensureCharacterProfile('陆梦');
    await psycheAtlasIntercept(host.chat);
    expect(host.prompt).toBe('');
    await atlas.setNameBlocked('陆梦',false);
    await psycheAtlasIntercept(host.chat);
    expect(host.prompt).toContain('陆梦');
  });
  it('uses the active one-to-one identity for anonymous narration and never guesses in group chats',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    host.name2='陆梦';
    host.groupId='群聊';
    await atlas.syncCurrentChat();
    await atlas.ensureCharacterProfile('陆梦');
    say('旁白','好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(20);
    delete host.groupId;
    await atlas.syncCurrentChat();
    await atlas.ensureCharacterProfile('陆梦');
    say('旁白','好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(28);
  });
  it('reads a standalone named status bar without simulating a turn',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    say('旁白','【陆梦】好感度：51 | 心契：9/10');
    await atlas.runPostTurnEvaluation();
    const person=await get();
    expect(person.longTermAffect.affection).toBe(51);
    expect(person.longTermAffect.cardTemplate[1].display).toBe('9/10');
    expect(person.meta.turnCount).toBe(0);
  });
  it('updates affection once, then respects real numbers and manual values',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    say('陆梦','陆梦的好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(28);
    say('陆梦','陆梦的好感度显著提升。\n【陆梦】好感度：60');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(60);
    await atlas.syncCardAffect('陆梦',{axis:'affection',policy:'manual'});
    say('陆梦','陆梦的好感度大幅下降。');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(60);
  });
  it('distinguishes signed deltas from a new absolute target', async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    say('陆梦','【陆梦】好感度：+5');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(25);
    say('陆梦','陆梦的好感度提升至50。');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(50);
  });
  it('does not credit someone else with a blocked character’s change',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    await atlas.setNameBlocked('白露',true);
    say('陆梦','白露的好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    expect((await get()).longTermAffect.affection).toBe(20);
  });
  it('keeps a labelled provisional estimate while the variable is stale',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    host.chatMetadata={variables:{陆梦:{好感度:30}}};
    await atlas.syncCardAffect('陆梦');
    say('陆梦','陆梦的好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    await atlas.syncCardAffect('陆梦');
    expect((await get()).longTermAffect.affection).toBe(38);
    host.chatMetadata.variables.陆梦.好感度=41;
    await atlas.syncCardAffect('陆梦');
    expect((await get()).longTermAffect.affection).toBe(41);
    expect((await get()).longTermAffect.syncMeta.affection.storyDelta).toBe(0);
  });
  it('shares a complete discovery and evaluation reply across the same turn',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    await atlas.updateSettings(createDefaultSettings({autoEnrollOnChat:true,api:{baseUrl:'https://mock.invalid',model:'atlas'}}));
    let count=0;
    globalThis.fetch=async(_,opts)=>{
      if(opts.method!=='POST')return new Response('{}');
      count++;
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({newCharacters:[],updates:[{characterKey:'陆梦',summary:'相遇'}]})}}]}));
    };
    say('陆梦','陆梦笑道：“好久不见。”');
    await atlas.runPostTurnEvaluation();
    await atlas.runPostTurnEvaluation();
    expect(count).toBe(1);
    expect((await get()).meta.turnCount).toBe(1);
  });
  it('handles a failed joint request locally without an identical second wait',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    await atlas.updateSettings(createDefaultSettings({autoEnrollOnChat:true,api:{baseUrl:'https://mock.invalid',model:'atlas'}}));
    let count=0;
    globalThis.fetch=async()=>{count++;throw Error('timeout')};
    say('陆梦','陆梦的好感度显著提升。');
    await atlas.runPostTurnEvaluation();
    expect(count).toBe(1);
    expect((await get()).longTermAffect.affection).toBe(28);
  });
  it('recovers missing evaluations after incomplete discovery replies',async()=>{
    await atlas.ensureCharacterProfile('陆梦');
    await atlas.updateSettings(createDefaultSettings({autoEnrollOnChat:true,api:{baseUrl:'https://mock.invalid',model:'atlas'}}));
    const bodies=[];
    globalThis.fetch=async(_,opts)=>{
      bodies.push(JSON.parse(opts.body));
      const reply=bodies.length===1?{newCharacters:[]}:{updates:[{characterKey:'陆梦',innerThought:'下回见。'}]};
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
    };
    say('陆梦','陆梦笑道：“好久不见。”');
    await atlas.runPostTurnEvaluation();
    expect(bodies).toHaveLength(2);
    expect(bodies[0].messages[1].content.split('好久不见')).toHaveLength(2);
    expect((await get()).liveProjection.innerThought).toBe('下回见。');
  });
  it('extends legacy timeouts while retaining user-defined longer waits',()=>{
    expect(createDefaultSettings({api:{timeoutMs:20000}}).api.timeoutMs).toBe(180000);
    expect(createDefaultSettings({api:{timeoutMs:750000}}).api.timeoutMs).toBe(750000);
    expect(normalizeChatLiveliness({casualMemories:[{text:'旧档'}]}).casualMemories[0].kind).toBe('note');
  });
});