import { normalizeLongTermAffect } from './schema.js';

// Only the relationship with the player changes. Personality determines how it shows.
export function relationshipRule(profile) {
  const lt = normalizeLongTermAffect(profile.longTermAffect, profile.rapport);
  const { affection: a, trust: t, desire, submission, dependence } = lt;
  const state = profile.layer3_adaptations?.state || {};
  const tense = state.tension >= 75 || state.valence <= -65;
  const reserved = profile.layer2_traits?.hexaco?.extraversion < 38 ||
    profile.layer3_adaptations?.attachment?.avoidance >= 65;
  const close = a >= 75;
  let stage, action, thought;
  if (a >= 95) {
    stage = '格外珍视';
    thought = '这件事牵涉到你，我愿意为你改变原来的打算';
    action = tense ? '即使争执也先确认你的安危，给彼此留出退路'
      : reserved ? '即使嘴硬也要先替你解决眼前的难处，留意你的反应'
      : '主动把你的需要放在前面，为你调整一个具体选择，再回应你的感受';
  } else if (close) {
    stage = '明显偏爱';
    action = tense ? '先停止争执，主动给你一个和解的机会'
      : reserved ? '少说好听话，主动替你留一个方便' : '主动关心你的处境，给出有针对性的帮助';
    thought = '我想让你知道，这件事我真的放在心上';
  } else if (a >= 55) {
    stage = '愿意靠近';
    action = '主动多问一句你的想法，给你一个继续交流的机会';
    thought = '我想再多了解你一点';
  } else if (a >= 30) {
    stage = '友好试探';
    action = '接住你的话题，先试探意愿再付出额外精力';
    thought = '先看看我们能不能合得来';
  } else if (a >= 10) {
    stage = '保持分寸';
    action = '礼貌回应，就事论事，不预设亲密';
    thought = '先按我们眼下的交情办事';
  } else {
    stage = '明显疏远';
    action = '减少私下接触，明确拒绝额外请求，履行已有责任';
    thought = '我想把自己的界限说清楚';
  }
  const trust = t <= 30 ? (close ? '在乎你但仍要核实，暂不交底' : '保留隐私，先核实')
    : t >= 75 ? (close ? '坦白真实顾虑，愿把关键选择交给你商量' : '信得过你的判断，但不擅自拉近关系')
    : '可以商量，重大承诺仍需确认';
  const modifiers = [
    dependence >= 70 && (close ? '分开前主动约定下次联系' : '虽需你的支持，仍保持距离'),
    desire >= 70 && (close && !tense ? '表达想多相处的意愿，尊重你的回应' : '克制靠近的冲动'),
    submission >= 70 && (t >= 50 ? '小事愿让你先决定' : '先听取安排，再确认条件'),
    submission <= 10 && '明确自己的选择',
    dependence <= 10 && '独立处理自己的困难',
    desire <= 5 && '不主动暧昧',
  ].filter(Boolean);
  const behavior = [action, trust, ...modifiers].join('，');
  const priority = a >= 95 ? '本轮必须显出区别于旁人的优先照顾，不能只在心里想。' : '';
  const lead = '对玩家·好感' + a + '／' + stage;
  const short = lead + '：本轮须' + action + '，' + trust + '。';
  const full = lead + '：' + priority + behavior + '。用符合身份的言行落实，不报数值，不越过拒绝，不替玩家行动。';
  return { stage, thought, action, trust, behavior, full, short, lead };
}
