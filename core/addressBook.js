import { normalizeRapport } from './schema.js';

// Prefer authored and user-edited terms. Fill gaps without guessing gender or family ties.
export function withAddresses(profile, previous, lore, player = '') {
  const rap = profile.rapport;
  const old = previous.rapport;
  if (!lore || previous.manualLocks?.characterLocked ||
      previous.manualLocks?.lockedPaths?.some(p=>p==='rapport'||p==='rapport.addressLadder')) return profile;
  const basis = lore + '\n' + (profile.immutableCore?.summary || '');
  const period = /仙|宗门|江湖|修真|灵力|古代|朝堂|侠客|剑客|师门/.test(basis);
  const formal = /清冷|高冷|寡言|疏离|严肃|冷淡|拘谨|沉稳|克制/.test(basis);
  const playful = /活泼|俏皮|爱笑|调皮|逗弄|外向/.test(basis);
  const playerName = /^[\u3400-\u9fffA-Za-z·]{1,12}$/.test(player) && !/^(user|用户|玩家)$/i.test(player) ? player : '';
  const muted = new Set(old.removedTerms || []);
  const terms = new Map();
  const add = (term, when, minIntimacy, moods) => {
    term = String(term || '').trim().slice(0,24);
    if (!term || term === profile.characterName || muted.has(term) || terms.has(term) || /[{}<>\n]/.test(term)) return;
    terms.set(term,{term,when,minIntimacy,moods,generated:true});
  };
  for (const item of old.addressLadder) if (!item.generated && !muted.has(item.term)) terms.set(item.term,item);
  for (const m of lore.matchAll(/(?:称呼|唤|叫|称)(?:玩家|用户|你|主角|\{\{user\}\})为?[：:「“『"]+([^」”』"。，\n]{1,12})/gi))
    add(m[1], '世界书中的惯称', 0, ['calm','serious']);
  for (const item of rap.addressLadder) {
    if (!old.addressLadder.some(x=>x.id===item.id)) add(item.term,item.when,item.minIntimacy,item.moods);
  }
  if (playerName) {
    add(playerName,'认真谈话，直呼其名',0,['calm','serious']);
    if (/^[\u3400-\u9fff]{2,4}$/.test(playerName)) {
      const tail = playerName.slice(-1);
      add('阿'+tail,'熟悉后的日常交流',45,['calm','admiring']);
      add('小'+tail,'轻松照应时',60,['playful','clingy']);
      if (!formal) add(tail+tail,'私下亲昵时',80,['clingy']);
    }
  }
  const groups = [
    ['尚不熟悉，礼貌开场',0,'calm serious guarded',period?'阁下 这位 这位朋友 足下 尊驾':'你 您 这位朋友 这位 朋友'],
    ['共同处理眼前的事',25,'serious calm',period?'同行之人 同路人 同伴 道友 同道':'搭档 同伴 老朋友 合作伙伴 可靠的搭档'],
    ['郑重表达敬意',45,'admiring serious',period?'知己 挚友 良友 益友 知音':'好朋友 挚友 知己 老搭档 知心朋友'],
    ['熟悉后轻声提醒',55,'lazy calm',formal?'老相识 那位贵人 你这人 这位忙人 旧友':'大忙人 夜猫子 慢性子 小迷糊 瞌睡虫'],
    ['有亲近基础的玩笑',playful?42:68,'playful excited',period?'小机灵鬼 促狭鬼 机灵鬼 小冤家 冤家':'小机灵鬼 机灵鬼 小聪明 小淘气 开心果'],
    ['轻微不满，绝不用于严肃争执',60,'tsundere',formal?'倔脾气 那位能人 好心人 你这倔人 固执鬼':'笨蛋 呆子 坏家伙 嘴硬的家伙 小骗子'],
    ['确认恋爱关系后私下使用',88,'clingy',formal?'心上人 心中人 牵挂之人 意中人 最挂念的人':'亲爱的 心上人 宝贝 小可爱 心尖儿'],
  ];
  for (const [when,min,moods,words] of groups) {
    for (const word of words.split(' ')) {
      if (terms.size >= 32) break;
      add(word,when,min,moods.split(' '));
    }
  }
  profile.rapport = normalizeRapport({ ...rap, removedTerms:[...muted], addressLadder:[...terms.values()] });
  return profile;
}
