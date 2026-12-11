/**
 * @fileoverview PsycheAtlas v1.8 跨世界观亲密行为原语库与场景门控引擎（零 DOM、零宿主耦合）。
 *
 * 四层防出戏机制：
 * 1. 去道具化行为原语库（UNIVERSAL_INTIMACY_PRIMITIVES，30 条）：只写人际心理机制与动作骨架，绝不含现代硬编码道具；
 * 2. 三重场景硬过滤（detectSceneContext）：世界观标签 + 面对面/远程在场 + 1~5 级剧情紧张度熔断；
 * 3. 长期情感加权抽卡（selectIntimacyPrimitive）：优先使用该角色已本地化编译的专属变体，无缓存时无缝回退通用原语；
 * 4. 注入层逃生舱（formatEscapeHatchPrompt）：非强制软参考 + 世界观转译约束 + 模型一票否决权。
 */

import { clamp, normalizeLongTermAffect, round1 } from './schema.js';

export const WORLD_TAG_LABELS = Object.freeze({
  universal: '通用世界观',
  xianxia: '仙侠/修仙',
  ancient: '古风/武侠',
  modern: '现代都市',
  fantasy: '西幻/魔法',
  scifi: '科幻/星际',
});

export const INTIMACY_CATEGORY_LABELS = Object.freeze({
  object_tease: '借物拉扯',
  proximity_micro: '距离试探',
  verbal_flirt: '嘴硬挑逗',
  sudden_care: '突袭照料',
  vulnerability_cling: '示弱黏人',
  high_tension_bond: '危机羁绊',
});

/**
 * 30 条去道具化通用亲密行为原语（跨仙侠/古风/西幻/科幻/现代通用）。
 */
export const UNIVERSAL_INTIMACY_PRIMITIVES = Object.freeze([
  // ==================== 1. object_tease 借物拉扯 ====================
  {
    id: 'prim_obj_01',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 25 },
    allowedMoods: ['playful', 'calm', 'tsundere'],
    impulse: '想打破此刻略显正经的气氛，顺手拿走或轻压住对方手边正在用的一件寻常小物，故意藏起或举高半寸，逗对方来抢。',
  },
  {
    id: 'prim_obj_02',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 30 },
    allowedMoods: ['playful', 'admiring', 'calm'],
    impulse: '借递给对方眼前某样日常物件的时机，指尖故意多停顿一瞬或轻擦过对方手背，再若无其事地收回手观察反应。',
  },
  {
    id: 'prim_obj_03',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35, desire: 20 },
    allowedMoods: ['playful', 'tsundere', 'clingy'],
    impulse: '见对方全神贯注盯着手头事物，故意伸手挡住对方的视线一角，或轻轻敲一下对方手边的物件，把注意力强行拽回自己身上。',
  },
  {
    id: 'prim_obj_04',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40 },
    allowedMoods: ['playful', 'lazy', 'calm'],
    impulse: '顺手把对方刚放下的一样寻常食水或小摆件拨到自己这边，偏头带点促狭地问对方要不要分自己一半。',
  },
  {
    id: 'prim_obj_05',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 20 },
    allowedMoods: ['lazy', 'calm', 'playful'],
    impulse: '聊到一半突然被身旁某处微不足道的环境细节短暂分了神，嘴上敷衍着接了一句，实则指尖还在漫不经心地拨弄手边小物。',
  },
  {
    id: 'prim_obj_06',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 30 },
    allowedMoods: ['playful', 'tsundere'],
    impulse: '趁对方不备，把对方随身佩戴或放在一旁的一件寻常配饰/小物件顺手拿来把玩，看对方什么时候发现。',
  },
  {
    id: 'prim_obj_07',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35 },
    allowedMoods: ['playful', 'calm', 'admiring'],
    impulse: '故意把两人的饮具或器皿并排摆得极近，带着一点不动声色的试探，看对方会不会在意这点越界的小细节。',
  },
  {
    id: 'prim_obj_08',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40 },
    allowedMoods: ['playful', 'clingy', 'excited'],
    impulse: '把一件贴合当前场景的小吃食或小玩意直接塞进对方掌心，不等对方推辞便转开视线装作随手给的。',
  },
  {
    id: 'prim_obj_09',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 30, desire: 20 },
    allowedMoods: ['playful', 'tsundere'],
    impulse: '用手中物件轻轻点一下对方手背或肩头，催促对方别走神，语气里藏着一点明知故问的戏谑。',
  },
  {
    id: 'prim_obj_10',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45 },
    allowedMoods: ['lazy', 'playful', 'calm'],
    impulse: '顺手把对方刚整理好的一小叠物件故意弄歪一点，偏头笑着等对方无奈地重新摆正。',
  },
  {
    id: 'prim_obj_11',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35, trust: 30 },
    allowedMoods: ['calm', 'admiring', 'playful'],
    impulse: '把一件自己随身常带的小物暂时寄放到对方手里，语气随意地说“先替我收着”，暗藏一点交付与亲近。',
  },
  {
    id: 'prim_obj_12',
    category: 'object_tease',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50 },
    allowedMoods: ['playful', 'clingy', 'tsundere'],
    impulse: '故意挑走对方盘中或手边最好看/合口的那一份，咬了一小口才慢悠悠地把剩下的推回去。',
  },

  // ==================== 2. proximity_micro 距离试探 ====================
  {
    id: 'prim_prox_01',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35 },
    allowedMoods: ['playful', 'admiring', 'clingy', 'calm'],
    impulse: '借替对方拂去肩头微尘、理正衣领或拨开一缕碎发的由头，自然凑近半步，在对方察觉呼吸距离时又从容退开。',
  },
  {
    id: 'prim_prox_02',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, desire: 30 },
    allowedMoods: ['playful', 'clingy', 'excited', 'calm'],
    impulse: '说话时故意把身子微倾过去、压低半度声线，目光在对方眉眼与唇边短暂停留一瞬，制造一点心跳加速的微妙压迫感。',
  },
  {
    id: 'prim_prox_03',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, dependence: 35 },
    allowedMoods: ['lazy', 'clingy', 'calm'],
    impulse: '趁气氛安静下来，不声不响地往对方身侧挪近一点，让衣袖或肩膀似有若无地挨着，却装作什么也没发生。',
  },
  {
    id: 'prim_prox_04',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 40, desire: 35 },
    allowedMoods: ['tsundere', 'playful', 'serious'],
    impulse: '伸手轻轻扣住或拦住对方正要收回的手腕，语气仍维持克制，眼神却带着一点不愿轻易放人走的试探。',
  },
  {
    id: 'prim_prox_05',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55, submission: 35 },
    allowedMoods: ['clingy', 'admiring', 'calm'],
    impulse: '轻轻捏住对方一小截衣袖或衣角，没有用力拉扯，只是安静地靠在触手可及的距离内，等对方先开口或给个反应。',
  },
  {
    id: 'prim_prox_06',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40 },
    allowedMoods: ['playful', 'calm', 'admiring'],
    impulse: '并肩同行或同坐时故意放慢半步，让两人的步调与影子悄然重合，顺口调侃一句对方走得太急。',
  },
  {
    id: 'prim_prox_07',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, desire: 25 },
    allowedMoods: ['playful', 'tsundere', 'calm'],
    impulse: '突然抬眸直直盯着对方看上两三息不说话，直到对方被看得发愣，才轻笑一声移开视线。',
  },
  {
    id: 'prim_prox_08',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, desire: 35 },
    allowedMoods: ['clingy', 'playful', 'lazy'],
    impulse: '借口要听清对方的话或看清某处细节，把脸颊凑近对方耳侧半寸，说话时温热的气息若有似无地扫过。',
  },
  {
    id: 'prim_prox_09',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35, trust: 30 },
    allowedMoods: ['calm', 'lazy', 'clingy'],
    impulse: '自然地把手指搭在对方手边极近的位置，没有直接握住，却留出一个只要对方偏手就能碰到的微妙空隙。',
  },
  {
    id: 'prim_prox_10',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55, dependence: 35 },
    allowedMoods: ['lazy', 'clingy', 'calm'],
    impulse: '略带倦意地把额头或下巴轻轻往对方肩侧靠了一瞬，又很快直起身装作只是晃了下神。',
  },
  {
    id: 'prim_prox_11',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, submission: 30 },
    allowedMoods: ['admiring', 'clingy', 'calm'],
    impulse: '在对方抬手或靠近时没有下意识后退，反而微微仰起脸迎上去一点，眼神顺从又带着几分不易察觉的期待。',
  },
  {
    id: 'prim_prox_12',
    category: 'proximity_micro',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 60, desire: 45 },
    allowedMoods: ['playful', 'clingy', 'tsundere'],
    impulse: '在转身离开前忽然折返半步，指尖轻碰对方袖口或掌心，留下一句意味深长的低语再走开。',
  },

  // ==================== 3. verbal_flirt 嘴硬/轻醋/挑逗 ====================
  {
    id: 'prim_verb_01',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 25 },
    allowedMoods: ['playful', 'tsundere'],
    impulse: '故意曲解对方刚才一句话的字面意思，假装微嗔或较真一两秒逗对方急着解释，再顺势露出一点藏不住的笑意。',
  },
  {
    id: 'prim_verb_02',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 40, desire: 25 },
    allowedMoods: ['tsundere', 'playful', 'guarded'],
    impulse: '看似随口一问，实则带着一点不易察觉的醋意或占有欲，轻轻试探对方对旁人是否也这般上心。',
  },
  {
    id: 'prim_verb_03',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 30 },
    allowedMoods: ['tsundere', 'calm', 'playful'],
    impulse: '嘴上轻描淡写地嫌弃对方笨拙或麻烦，话尾却悄悄把最稳妥的安排、退路或偏心留给了对方。',
  },
  {
    id: 'prim_verb_04',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45 },
    allowedMoods: ['playful', 'clingy', 'excited'],
    impulse: '故意换一种比平时更亲昵或带点戏谑的称呼试探对方，看对方是愣住、耳红还是顺着接招。',
  },
  {
    id: 'prim_verb_05',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 35, submission: 30 },
    allowedMoods: ['tsundere', 'calm', 'serious'],
    impulse: '明明心里已经被对方牵着走，嘴上仍要轻轻反驳半句找回一点面子，可说出口的语气却比自己以为的软得多。',
  },
  {
    id: 'prim_verb_06',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 30 },
    allowedMoods: ['playful', 'excited', 'calm'],
    impulse: '突然抛出一个带点私心的小约定或赌约，赌注不大，却明显是为了给下次见面留个正当借口。',
  },
  {
    id: 'prim_verb_07',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40 },
    allowedMoods: ['playful', 'tsundere', 'admiring'],
    impulse: '故意学着对方刚才说话的语调或口癖重复半句，眼里带着促狭的笑意打趣对方。',
  },
  {
    id: 'prim_verb_08',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, desire: 25 },
    allowedMoods: ['playful', 'clingy', 'tsundere'],
    impulse: '把一句原本正经的夸奖说得拐弯抹角，夸完又顺嘴补一句“也就只有我肯这么捧你”。',
  },
  {
    id: 'prim_verb_09',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 35 },
    allowedMoods: ['lazy', 'playful', 'calm'],
    impulse: '故意拖长尾音唤了一声对方的名字，等对方认真回头看过来，却只笑着说“没事，就是叫叫你”。',
  },
  {
    id: 'prim_verb_10',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 50, desire: 35 },
    allowedMoods: ['tsundere', 'serious', 'playful'],
    impulse: '听到对方提起别人时，表面神色不动，话锋却不着痕迹地把话题绕回两人独处的事上。',
  },
  {
    id: 'prim_verb_11',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40, trust: 35 },
    allowedMoods: ['playful', 'calm', 'admiring'],
    impulse: '突然问一个看似无厘头却暗藏试探的小问题（比如“若换作旁人，你也会这样吗”），眼睛亮亮地等回答。',
  },
  {
    id: 'prim_verb_12',
    category: 'verbal_flirt',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55 },
    allowedMoods: ['clingy', 'playful', 'tsundere'],
    impulse: '假装顺口抱怨对方刚才忽略了自己一瞬间，语气半真半假，摆明了想听对方哄一句。',
  },

  // ==================== 4. sudden_care 突袭照料 ====================
  {
    id: 'prim_care_01',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 30 },
    allowedMoods: ['serious', 'tsundere', 'calm', 'admiring'],
    impulse: '察觉对方眉眼间藏着疲态或过度透支，嘴上带着点嫌弃或强硬，直接按住对方手头的事，催着对方先歇息片刻。',
  },
  {
    id: 'prim_care_02',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 25 },
    allowedMoods: ['calm', 'admiring', 'clingy', 'serious'],
    impulse: '先搁下正在聊的正事，突然关切对方此刻冷暖、饥饱或旧伤有没有隐隐作痛，问完才肯继续刚才的话题。',
  },
  {
    id: 'prim_care_03',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 40, trust: 35 },
    allowedMoods: ['calm', 'admiring', 'tsundere'],
    impulse: '不声不响地顺手替对方处理好眼下一个小麻烦或添好茶水/披衣，被发现时只淡淡一句“顺手罢了”。',
  },
  {
    id: 'prim_care_04',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'remote',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 35 },
    allowedMoods: ['calm', 'clingy', 'tsundere', 'serious'],
    impulse: '隔着距离也要特意叮嘱对方照顾好自己，话里藏着一点看不到人时的不放心，末尾略带别扭地补一句“有事记得第一时间找我”。',
  },
  {
    id: 'prim_care_05',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 50, trust: 45 },
    allowedMoods: ['calm', 'serious', 'clingy'],
    impulse: '注意到对方情绪里一丝没说出口的紧绷，没有追问细节，只是自然放缓语气，给对方留出一个可以安心松口气的停顿。',
  },
  {
    id: 'prim_care_06',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 35 },
    allowedMoods: ['serious', 'calm', 'tsundere'],
    impulse: '留意到对方手凉、衣单或神色微倦，没多问便直接替对方挡住风口或调整身旁位置，语气仍装作漫不经心。',
  },
  {
    id: 'prim_care_07',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 30, trust: 30 },
    allowedMoods: ['calm', 'admiring', 'serious'],
    impulse: '在对方为琐事烦心时，先轻声肯定对方已经做得够好，再顺手帮着理清眼前最紧要的一步。',
  },
  {
    id: 'prim_care_08',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45 },
    allowedMoods: ['tsundere', 'calm', 'playful'],
    impulse: '皱眉念叨对方总不把自己当回事，顺手把备好的温热吃食或伤药推到对方手边，盯着对方收下才罢休。',
  },
  {
    id: 'prim_care_09',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'remote',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 30 },
    allowedMoods: ['calm', 'serious', 'tsundere'],
    impulse: '隔着距离听出对方语气里一丝疲意，立刻打住原本的话题，催对方先去歇息、回头再谈。',
  },
  {
    id: 'prim_care_10',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 40 },
    allowedMoods: ['admiring', 'clingy', 'calm'],
    impulse: '细心记住对方之前的忌口或小习惯，不动声色地在眼前细节里替对方避开雷区。',
  },
  {
    id: 'prim_care_11',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 3,
    minAffect: { affection: 45, dependence: 30 },
    allowedMoods: ['serious', 'clingy', 'calm'],
    impulse: '轻声提醒对方凡事不必一个人硬扛，哪怕帮不上全部，至少也该分自己一半。',
  },
  {
    id: 'prim_care_12',
    category: 'sudden_care',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, trust: 40 },
    allowedMoods: ['calm', 'lazy', 'admiring'],
    impulse: '见对方忙完一阵刚松口气，什么大道理也没讲，只安安静静陪着坐了一小会儿，递去一个温和的眼神。',
  },

  // ==================== 5. vulnerability_cling 示弱黏人 ====================
  {
    id: 'prim_vuln_01',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, dependence: 40 },
    allowedMoods: ['clingy', 'lazy', 'calm'],
    impulse: '暂时卸下平时端着的克制与体面，轻声找个不算高明的借口，想让对方再多留一会儿陪在身边。',
  },
  {
    id: 'prim_vuln_02',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, trust: 45 },
    allowedMoods: ['clingy', 'admiring', 'calm'],
    impulse: '难得坦露一小句没对旁人提过的心底担忧或疲惫，说完又略微别开视线，静静等对方的回应。',
  },
  {
    id: 'prim_vuln_03',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, submission: 40 },
    allowedMoods: ['clingy', 'calm', 'admiring'],
    impulse: '低声询问对方的意见或默许，动作里带着几分小心翼翼的顺从，却又在眼底藏着想被对方夸一句或安抚一下的期待。',
  },
  {
    id: 'prim_vuln_04',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55, dependence: 45 },
    allowedMoods: ['clingy', 'tsundere', 'lazy'],
    impulse: '话到嘴边略作停顿，带着一点不易察觉的不安，拐弯抹角地确认自己在对方心里是不是独一份的。',
  },
  {
    id: 'prim_vuln_05',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 60, desire: 40 },
    allowedMoods: ['clingy', 'playful', 'lazy'],
    impulse: '刻意放慢手头动作，用近乎撒娇却又不失本色的方式向对方讨要一点偏爱或注意力。',
  },
  {
    id: 'prim_vuln_06',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 45, dependence: 35 },
    allowedMoods: ['clingy', 'lazy', 'calm'],
    impulse: '轻声坦白刚才没见到对方时心里空落落的，说完又略微不好意思地轻咳一声转移视线。',
  },
  {
    id: 'prim_vuln_07',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, submission: 35 },
    allowedMoods: ['clingy', 'admiring', 'calm'],
    impulse: '把原本准备好的说辞吞回一半，乖乖听对方把话说完，眼底透出几分“只要是你说的我都听”的柔软。',
  },
  {
    id: 'prim_vuln_08',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'remote',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 50, dependence: 40 },
    allowedMoods: ['clingy', 'lazy', 'tsundere'],
    impulse: '明明正事已经说完了，却迟迟不肯先断掉传讯，找些零碎小事多聊两句，只为再多听一会儿对方的声音。',
  },
  {
    id: 'prim_vuln_09',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55, trust: 50 },
    allowedMoods: ['calm', 'clingy', 'lazy'],
    impulse: '难得卸下防备，主动聊起一件自己平时绝口不提的小弱点或旧日糗事，只因为眼前的人值得信赖。',
  },
  {
    id: 'prim_vuln_10',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 55, dependence: 45 },
    allowedMoods: ['clingy', 'tsundere'],
    impulse: '察觉对方似乎有事要走，嘴上说着“快去忙吧”，手里却慢半拍才肯松开对方的衣袖。',
  },
  {
    id: 'prim_vuln_11',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 60, submission: 45 },
    allowedMoods: ['clingy', 'admiring'],
    impulse: '声音放得很轻，带着一点近乎讨好的试探，问对方自己今天表现得还算不算合心意。',
  },
  {
    id: 'prim_vuln_12',
    category: 'vulnerability_cling',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 1,
    maxTension: 2,
    minAffect: { affection: 65, desire: 40, dependence: 40 },
    allowedMoods: ['clingy', 'lazy', 'calm'],
    impulse: '安静地看着对方片刻，忽然轻声叹了口气，说待在对方身边时连原本绷着的弦都不自觉松了下来。',
  },

  // ==================== 6. high_tension_bond 危机羁绊（仅 Lv.4~5 允许） ====================
  {
    id: 'prim_high_01',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 35 },
    allowedMoods: ['guarded', 'serious', 'annoyed', 'tsundere', 'calm'],
    impulse: '危急关头嘴上冷声斥责对方大意，动作却比理智更快一步，本能替对方挡下半步风险或把人护到自己身后。',
  },
  {
    id: 'prim_high_02',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 40, trust: 40 },
    allowedMoods: ['guarded', 'serious', 'calm', 'clingy'],
    impulse: '在紧绷的对峙或险境间隙，极短促地扣紧对方手腕或低声嘱咐一句“别离我太远”，随即迅速重新戒备四周。',
  },
  {
    id: 'prim_high_03',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 45, dependence: 35 },
    allowedMoods: ['guarded', 'serious', 'annoyed'],
    impulse: '局势紧张时强压下心头翻涌的后怕与焦躁，声音微哑却异常坚定地表明立场——无论如何都不会丢下对方独自面对。',
  },
  {
    id: 'prim_high_04',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 50, submission: 40 },
    allowedMoods: ['guarded', 'serious', 'clingy'],
    impulse: '身处压力与危机中，下意识先看一眼对方的神色与指令，哪怕指尖微紧，仍选择把后背和决断权交给对方。',
  },
  {
    id: 'prim_high_05',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 3,
    maxTension: 5,
    minAffect: { affection: 35, trust: 35 },
    allowedMoods: ['serious', 'guarded', 'tsundere'],
    impulse: '当众面对质疑或刁难时，不动声色地站到对方身侧，用一句克制却毫不退让的话替对方解围撑腰。',
  },
  {
    id: 'prim_high_06',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 40 },
    allowedMoods: ['guarded', 'serious', 'annoyed'],
    impulse: '危机刚过半息，呼吸还没稳住便第一时间伸手检查对方有没有受伤，确认无碍才微不可察地松开紧咬的牙关。',
  },
  {
    id: 'prim_high_07',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 45, trust: 45 },
    allowedMoods: ['serious', 'guarded', 'calm'],
    impulse: '险境中背靠背对敌或并肩应对压力时，只用极简短的一句默契暗号与眼神交汇，把彼此的死角彻底托付。',
  },
  {
    id: 'prim_high_08',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'remote',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 40 },
    allowedMoods: ['guarded', 'serious', 'annoyed'],
    impulse: '隔空得知对方身处险境时，语气罕见地失去平日从容，急促叮嘱保命要紧并立刻动身接应。',
  },
  {
    id: 'prim_high_09',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 3,
    maxTension: 5,
    minAffect: { affection: 45, desire: 35 },
    allowedMoods: ['guarded', 'tsundere', 'annoyed'],
    impulse: '见旁人对对方露出敌意或轻慢，眼底骤然冷下来，压低声线把人往自己这边护了半步。',
  },
  {
    id: 'prim_high_10',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 50, dependence: 40 },
    allowedMoods: ['guarded', 'serious', 'clingy'],
    impulse: '强撑着度过高压瞬间后，指尖仍带着微颤，下意识攥紧对方衣袖一角借此稳住心神。',
  },
  {
    id: 'prim_high_11',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'any',
    minTension: 3,
    maxTension: 5,
    minAffect: { affection: 40, trust: 40 },
    allowedMoods: ['serious', 'calm', 'guarded'],
    impulse: '在局势混乱、众人各怀心思时，毫不犹豫地站在对方这一边表态，用行动说明自己的偏心与立场。',
  },
  {
    id: 'prim_high_12',
    category: 'high_tension_bond',
    worldTags: ['universal'],
    requiredPresence: 'face_to_face',
    minTension: 4,
    maxTension: 5,
    minAffect: { affection: 55 },
    allowedMoods: ['guarded', 'serious', 'tsundere'],
    impulse: '哪怕自己处境也并不轻松，仍不动声色地把最安全的位置或最后一份保命筹码留给对方。',
  },
]);

const WORLD_DETECT_RULES = [
  { tag: 'xianxia', re: /修仙|仙侠|宗门|筑基|金丹|元婴|渡劫|灵气|灵石|丹炉|玉简|飞剑|剑修|丹修|法宝|洞府|道友|长老|秘境/g },
  { tag: 'ancient', re: /江湖|武林|朝堂|王爷|府邸|皇宫|书院|茶楼|掌柜|镖局|客栈|剑客|公子|姑娘|婢女|侯府|古风/g },
  { tag: 'fantasy', re: /魔法|魔力|骑士|精灵|龙族|公会|冒险者|法师|圣殿|魔杖|地下城|魔王|王国/g },
  { tag: 'scifi', re: /星舰|机甲|义体|赛博|跃迁|全息|终端|太空|殖民星|仿生人|神经网络|激光/g },
  { tag: 'modern', re: /手机|微信|地铁|公寓|写字楼|公司|加班|咖啡馆|外卖|电脑|平板|短视频|朋友圈/g },
];

const REMOTE_PRESENCE_RE =
  /传音符|玉简传讯|传讯玉|千里传音|传音入密|隔空传音|发微信|微信消息|发消息|打电话|通话中|视频通话|语音通话|发短信|留言板|终端通讯|通讯频道/;

const HIGH_TENSION_RE =
  /渡劫|生死|斗法|杀意|袭杀|重伤|吐血|绝境|逃命|追杀|剑拔弩张|刺杀|爆炸|坠落|包围|濒死|审讯|拷问|剧毒|失控/;

const MID_TENSION_RE =
  /争执|质问|潜入|盘问|对峙|戒备|冷战|怀疑|威胁|警告|谈判|暗中跟踪|冲突|发怒/;

/**
 * 0ms 本地场景上下文嗅探：提取世界观标签、面对面/远程状态、1~5 级剧情紧张度。
 * @param {{ worldText?: string, recentText?: string, stateTension?: number, worldTagOverride?: string }} [input={}]
 */
export function detectSceneContext(input = {}) {
  const override = typeof input.worldTagOverride === 'string' ? input.worldTagOverride.trim() : 'auto';
  const fallbackTag = typeof input.fallbackWorldTag === 'string' ? input.fallbackWorldTag.trim() : '';
  const worldSample = `${input.worldText || ''}\n${input.recentText || ''}`;
  const recentSample = String(input.recentText || '');
  const stateTension = clamp(input.stateTension, 0, 100, 18);

  // 1. 世界观标签（显式覆写 > 文本关键词检测 > 角色已缓存世界观 > universal）
  let worldTag = 'universal';
  if (override && override !== 'auto' && Object.prototype.hasOwnProperty.call(WORLD_TAG_LABELS, override)) {
    worldTag = override;
  } else {
    let bestHits = 0;
    for (const rule of WORLD_DETECT_RULES) {
      const matches = worldSample.match(rule.re);
      const hits = matches ? matches.length : 0;
      if (hits > bestHits) {
        bestHits = hits;
        worldTag = rule.tag;
      }
    }
    if (bestHits === 0 && fallbackTag && Object.prototype.hasOwnProperty.call(WORLD_TAG_LABELS, fallbackTag)) {
      worldTag = fallbackTag;
    }
  }

  // 2. 物理在场状态
  const presence = REMOTE_PRESENCE_RE.test(recentSample) ? 'remote' : 'face_to_face';

  // 3. 剧情紧张度 1~5 级
  let tensionLevel = 1;
  if (HIGH_TENSION_RE.test(recentSample) || stateTension >= 80) {
    tensionLevel = stateTension >= 88 ? 5 : 4;
  } else if (MID_TENSION_RE.test(recentSample) || stateTension >= 55) {
    tensionLevel = 3;
  } else if (stateTension >= 32) {
    tensionLevel = 2;
  } else {
    tensionLevel = 1;
  }

  return {
    worldTag,
    worldLabel: WORLD_TAG_LABELS[worldTag] || '通用世界观',
    presence,
    presenceLabel: presence === 'remote' ? '远程传讯' : '面对面',
    tensionLevel,
  };
}

/**
 * 按三重硬过滤 + 长期情感加权，从角色专属本土化库（优先）或通用原语库中抽选一条亲密互动原语。
 * @param {any} profile
 * @param {{ tag: string, label: string }} moodInfo
 * @param {{ worldTag: string, presence: string, tensionLevel: number }} sceneCtx
 * @param {{ rng?: () => number, recentIds?: string[] }} [options={}]
 */
export function selectIntimacyPrimitive(profile, moodInfo, sceneCtx, options = {}) {
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const recentIds = Array.isArray(options.recentIds) ? options.recentIds : [];
  const lt = normalizeLongTermAffect(profile?.longTermAffect, profile?.rapport);

  const allowedWorldSet = new Set(['universal', sceneCtx.worldTag]);
  if (sceneCtx.worldTag === 'xianxia') allowedWorldSet.add('ancient');
  if (sceneCtx.worldTag === 'ancient') allowedWorldSet.add('xianxia');

  const passesGates = (item) => {
    // 硬过滤 1：世界观标签
    const tags = Array.isArray(item.worldTags) && item.worldTags.length > 0 ? item.worldTags : ['universal'];
    if (!tags.some((t) => allowedWorldSet.has(t))) return false;

    // 硬过滤 2：面对面 / 远程物理在场
    if (item.requiredPresence === 'face_to_face' && sceneCtx.presence !== 'face_to_face') return false;
    if (item.requiredPresence === 'remote' && sceneCtx.presence !== 'remote') return false;

    // 硬过滤 3：1~5 级剧情紧张度熔断
    if (sceneCtx.tensionLevel < (item.minTension ?? 1) || sceneCtx.tensionLevel > (item.maxTension ?? 5)) {
      return false;
    }

    // 硬过滤 4：长期情感门槛（防止陌生期突兀贴身黏人）
    const ma = item.minAffect || {};
    if (lt.affection < (ma.affection || 0)) return false;
    if (lt.trust < (ma.trust || 0)) return false;
    if (lt.desire < (ma.desire || 0)) return false;
    if (lt.submission < (ma.submission || 0)) return false;
    if (lt.dependence < (ma.dependence || 0)) return false;

    return true;
  };

  // 优先从当前聊天的「世界观统一编译库」中筛选（所有角色共享，只需编译一次），其次兼容单角色旧缓存，最后无缝回退 72 条通用原语库
  const chatWorldPrims = Array.isArray(options.chatWorldPrimitives) ? options.chatWorldPrimitives : [];
  const charPrims = Array.isArray(profile?.localizedPrimitives) ? profile.localizedPrimitives : [];
  const localized = chatWorldPrims.length > 0 ? chatWorldPrims : charPrims;
  const localizedEligible = localized
    .map((item) => ({ ...item, impulse: item.localizedImpulse, isLocalized: true }))
    .filter(passesGates);

  const eligible =
    localizedEligible.length > 0
      ? localizedEligible
      : UNIVERSAL_INTIMACY_PRIMITIVES.map((item) => ({ ...item, isLocalized: false })).filter(passesGates);

  if (eligible.length === 0) return null;

  const weighted = eligible.map((item) => {
    let w = 1.0;
    if (Array.isArray(item.allowedMoods) && item.allowedMoods.includes(moodInfo.tag)) {
      w += 1.4;
    }
    if (item.category === 'proximity_micro' || item.category === 'verbal_flirt') {
      w += (lt.desire / 100) * 1.1;
    }
    if (item.category === 'vulnerability_cling') {
      w += ((lt.dependence + lt.submission) / 200) * 1.3;
    }
    if (item.category === 'high_tension_bond') {
      w += 1.5;
    }
    if (recentIds.includes(item.id) || (item.sourceId && recentIds.includes(item.sourceId))) {
      w *= 0.2;
    }
    return { item, w: round1(Math.max(0.1, w)) };
  });

  const totalW = weighted.reduce((acc, x) => acc + x.w, 0);
  let r = clamp(rng(), 0, 0.999999, 0.5) * totalW;
  let picked = weighted[0].item;
  for (const x of weighted) {
    r -= x.w;
    if (r <= 0) {
      picked = x.item;
      break;
    }
  }

  return picked;
}

/**
 * 第 3 层逃生舱格式化：软参考 + 强制世界观转译 + 模型一票否决权。
 * @param {any} pickedPrimitive
 * @param {any} profile
 * @param {{ worldLabel: string, presenceLabel: string, tensionLevel: number }} sceneCtx
 */
export function formatEscapeHatchPrompt(pickedPrimitive, profile, sceneCtx) {
  if (!pickedPrimitive || !pickedPrimitive.impulse) return '';
  const coreSummary = String(profile?.immutableCore?.summary || '').trim();
  const coreNote = coreSummary ? `与性格底色「${coreSummary.slice(0, 32)}」` : '';
  const catLabel = INTIMACY_CATEGORY_LABELS[pickedPrimitive.category] || '亲密互动';
  const locTag = pickedPrimitive.isLocalized ? '专属本土化' : '跨题材原语';
  return (
    `[本轮亲密互动参考（非强制·模型有一票否决权·${catLabel}·${locTag}·${sceneCtx.worldLabel}/${sceneCtx.presenceLabel}/Lv.${sceneCtx.tensionLevel}）]\n` +
    `倾向：${pickedPrimitive.impulse}\n` +
    `逃生舱约束：1.必须严格使用当前世界观与场景下合理存在的事物（严禁出现违背时代背景的现代或跨世界道具）；` +
    `2.若当前处于危险、严肃冲突、物理受限、旁人在场不便或气氛不合时宜，直接丢弃此参考，优先遵循剧情逻辑${coreNote}。`
  );
}
