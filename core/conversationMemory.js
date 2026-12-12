import { createId, normalizeChatLiveliness } from './schema.js';

const commitment = /我(?:们)?(?:答应|保证|承诺|说好|一定|会(?:陪|带|帮|去|还|来|给|送|等|记得)|约好)|约定|说好了|一言为定|(?:今晚|明天|明晚|后天|下次|周[一二三四五六日天]|待会|稍后).{0,16}(?:带你|陪你|给你|找你|接你|去接|我来|一起|来看|赴约|还你|送你|请你|等你|见面|见吧|见$|不见不散)/;
const casual = /想吃|想去|想看|想学|喜欢|讨厌|不爱|爱喝|过敏|失眠|熬夜|感冒|头疼|头痛|买了|打算|计划|准备|奶茶|火锅|咖啡|游戏|电影|加班|考试|面试|比赛|练习|生日|习惯|搬家|养了|最近|下次|昨天|明天|今天我|我今天|我在|我有|我刚|我换|我家|最爱|不吃|害怕|睡不着|过两天|想要/;
const timeJump = /第二天|次日|翌日|隔天|一夜过去|天亮了|几天后|次晨|第二日|转眼到了第二天/;
const missed = /失约|爽约|放(?:了)?鸽子|没有赴约|没能赴约|没(?:有)?来|没(?:有)?去|没(?:有)?到场|没(?:有)?兑现|没(?:有)?履行|忘(?:记)?了约定|已经?过了约定的?时间|约定的?时间(?:已|早就|已经)过/;
const cancel = /取消|作废|不用等|不用来了|约定算了|不去了/;
const fulfilled = /如约|赴约了|兑现了|履行了|已经.{0,14}(?:了|啦)|我来(?:了|啦)|我到了|带来(?:了|啦)|买好(?:了|啦)|送到(?:了|啦)|给你带了|还给你了/;
const reschedule = /改到|改成|改约|改期|推迟|延期/;

function deadline(text, now) {
  const d = new Date(now);
  const relative = /(\d+|半|一|两|二|三|四|五|十)(分钟|小时|天)后/.exec(text);
  if (relative) {
    const n = Number(relative[1]) || ({半:0.5,一:1,两:2,二:2,三:3,四:4,五:5,十:10})[relative[1]];
    return now + n * ({分钟:60000,小时:3600000,天:86400000})[relative[2]];
  }
  const weekday = /(下周|周|星期)([一二三四五六日天])/.exec(text);
  const clock = /(\d{1,2}|十[一二]?|[一二三四五六七八九两])(?:点|[:：])(\d{1,2}|半)?/.exec(text);
  if (!weekday && !clock && !/今晚|今天|明天|明早|明晚|后天/.test(text)) return null;
  let days = /后天/.test(text) ? 2 : /明天|明早|明晚/.test(text) ? 1 : 0;
  if (weekday) {
    const target = '一二三四五六日'.indexOf(weekday[2].replace('天','日'));
    const diff = target - ((d.getDay()+6)%7);
    days = weekday[1] === '下周' ? diff + 7 : (diff+7)%7;
  }
  let hour = clock ? Number(clock[1]) : /明早|早上/.test(text) ? 11 : 23;
  if (Number.isNaN(hour)) hour = ['零','一','二','三','四','五','六','七','八','九','十','十一','十二'].indexOf(clock[1].replace('两','二'));
  if (/下午|晚|夜里/.test(text) && hour < 12) hour += 12;
  const minute = clock ? clock[2] === '半' ? 30 : Number(clock[2] || 0) : 59;
  if (hour > 23 || minute > 59) return null;
  d.setDate(d.getDate()+days);
  d.setHours(hour,minute,0,0);
  return d.getTime();
}

function topics(text) {
  const tokens = String(text).toLowerCase().replace(/我答应|明天|今晚|今天|下次|昨天|最近|一起|已经|准备|真的|喜欢|记得|记住|约定|不要|我们|你们|还是|可以|时候|这个|那个|怎么|什么|有点|因为|后来|过了|到了|给你|陪你|带你/g,' ');
  const result = new Set(tokens.match(/[a-z]{3,}/g) || []);
  for (const word of tokens.match(/[\u3400-\u9fff]+/g) || []) {
    for (let i=1; i<word.length; i++) result.add(word.slice(i-1,i+1));
  }
  return result;
}
function overlap(a,b) {
  const left = topics(a);
  return [...topics(b)].some(t => left.has(t));
}

// Category matches are only for conversational references. A vague subject
// match must never mark a specific promise fulfilled or cancelled.
const relatedTopics = [
  /喝点|喝什么|饮品|饮料|咖啡|奶茶|花茶|绿茶|红茶|果汁|热可可|牛奶/,
  /点菜|点餐|吃点|吃什么|吃饭|晚餐|午餐|早餐|餐馆|餐厅|火锅|忌口|过敏/,
  /熬夜|晚安|睡觉|休息|失眠|睡不着|困了|没睡|睡得/,
  /备考|考试|复习|成绩|考得|考完|考场/,
  /影院|电影|看片|看什么|新片/,
];
function relevant(a,b) {
  return overlap(a,b) || relatedTopics.some(pattern=>pattern.test(a) && pattern.test(b));
}

export function rememberTurn(live, { text, sourceId, owners = [], now = Date.now(), summary = '', story = '' }) {
  const next = normalizeChatLiveliness(live);
  const clean = String(text || '').trim();
  const known = next.memoryInputs.includes(sourceId);
  const pending = next.casualMemories.filter(m => m.kind === 'promise' &&
    ['open','asked'].includes(m.status) && m.sourceId !== sourceId &&
    (!m.owners.length || owners.some(key=>m.owners.includes(key))));
  const hint = clean + '\n' + story;
  const related = pending.filter(m => overlap(m.text, clean));
  const matched = related.length === 1 ? related[0] : pending.length === 1 ? pending[0] : null;
  for (const m of pending) {
    if (matched === m && !known && cancel.test(clean)) m.status = 'cancelled';
    else if (matched === m && !known && reschedule.test(clean)) {
      m.text = (m.text.split(' · 改期')[0].slice(0,95) + ' · 改期 ' + clean).slice(0,160);
      m.dueAt = deadline(clean, now);
      m.overdue = false;
      m.status = 'open';
      m.sourceId = sourceId;
      m.turnIndex = next.turnIndex;
      m.lastRecallTurn = null;
    } else if (matched === m && /(?:你|玩家)(?:果然|终于|也)?(?:如约|兑现了承诺|履行了约定)/.test(story) &&
        !/没|并未|无法|未能|如果|假如/.test(story)) m.status = 'done';
    else if (matched === m && !known && fulfilled.test(clean) && !/没|未能|无法|不能|忘了/.test(clean)
        && (related.length || /赴约|如约|兑现|履行|我来[了啦]|我到了/.test(clean))) m.status = 'done';
    else if ((matched === m && missed.test(hint) && !/并未失约|没有失约|没(?:有)?爽约/.test(hint)) ||
      (timeJump.test(hint) && /今晚|今天|当晚|待会|稍后/.test(m.text)) ||
      (/两天后|第三天|两日后/.test(hint) && /明天|明早|明晚/.test(m.text)) ||
      (/几天后|数日后|一周后|几日后|三天后|第四天/.test(hint) && /今晚|今天|明天|明早|明晚|后天/.test(m.text))) m.overdue = true;
  }
  if (!clean || !sourceId) return next;
  if (/别记|不要记|不要保存/.test(clean)) return next;
  const clauses = clean.split(/[。！？!?\r\n]+/).map(t=>t.trim()).filter(t=>t.length>=3);
  const hits = clauses.filter(t => (commitment.test(t) || casual.test(t)) &&
    !/^(?:如果|假如|你说)|别记|不要记|不记得|不要保存/.test(t) && !cancel.test(t) && !/如约|已履行|已兑现/.test(t) &&
    !reschedule.test(t) && !missed.test(t)).slice(0,5);
  if (!hits.length && summary && !known && !/别记|不要记|不要保存|改期|取消/.test(clean)) hits.push(summary);
  if (!known && hits.length) next.memoryInputs = [...next.memoryInputs,sourceId].slice(-60);
  for (const sentence of hits) {
    const value = sentence.slice(0,160);
    const kind = commitment.test(value) && !/没答应|不答应|从未|假如|如果/.test(value) ? 'promise' : 'note';
    const same = next.casualMemories.find(m => m.sourceId === sourceId && m.text === value);
    if (same) {
      if (!same.owners.length && owners.length) same.owners = owners;
      continue;
    }
    if (known || next.casualMemories.some(m=>m.text===value && m.status==='open' &&
        m.owners.join('|')===owners.join('|'))) continue;
    next.casualMemories.push({
      id:createId('cmem'), text:value, kind, sourceId, owners, status:'open',
      dueAt:kind==='promise' ? deadline(value,now) : null, turnIndex:next.turnIndex, createdAt:now,
    });
  }
  while (next.casualMemories.length>30) {
    const idx = next.casualMemories.findIndex(m=>m.kind!=='promise'||m.status!=='open');
    next.casualMemories.splice(Math.max(0,idx),1);
  }
  return normalizeChatLiveliness(next);
}

export function pickFollowUp(live, key, options, turn) {
  if (options.isSwipe) return null;
  const now = options.nowMs ?? Date.now();
  const topic = options.topic || '';
  const valid = live.casualMemories.filter(m => m.status === 'open' &&
    (m.owners.includes(key) || (!m.owners.length && !m.sourceId)) && (!options.sourceId || m.sourceId !== options.sourceId) &&
    (!m.lastRecallTurn || turn - m.lastRecallTurn >= 5));
  const due = valid.find(m=>m.kind==='promise' && (m.overdue || (options.realTime && m.dueAt && now > m.dueAt)));
  if (due) return { memory:due, line:'约定跟进：关于「'+due.text.slice(0,52)+'」，若仍未履行，先关心近况，再自然问原因或是否改期。若已解释则接住解释，不要追责。' };
  if (live.casualMemories.some(m => m.lastRecallTurn && turn - m.lastRecallTurn < 3)) return null;
  const note = valid.find(m=>m.kind==='note' && turn - m.turnIndex >= 2 && m.recalledCount<3 && relevant(m.text,topic));
  return note ? {memory:note,line:'顺着当前话题提及「'+note.text.slice(0,60)+'」，用它调整选择或问一句近况，避免照背。'} : null;
}
