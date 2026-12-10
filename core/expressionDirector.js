/** @fileoverview Continuous affect-to-performance cues and compact Chinese directing prompts. */

import { AFFECT_SPECS, clamp, round1 } from './schema.js';
import { computeDominantEmotion, computeInhibition } from './affectEngine.js';

/** @typedef {ReturnType<typeof import('./schema.js').createDefaultCharacterState>} CharacterPulseState */
/** @typedef {{key: string, title: string, directive: string}} ExtremeOverride */
/** @typedef {{speechFragmentation: number, proactiveClinginess: number, thornyDefensiveness: number, softnessYield: number, vocalTone: string, eyeAndPostureCue: string, pacingDirective: string, extremeOverrides: ExtremeOverride[]}} ExpressionMetrics */

const STAGES = { stranger: '陌生', acquaintance: '相识', ambiguous: '暧昧', intimate: '亲密' };
const AXIS_NAMES = {
  valence: '愉悦', arousal: '唤醒', energy: '精力', longing: '思念', intimacy: '亲密', trust: '信任',
  jealousy: '醋意', anger: '怒气', grievance: '委屈', shame: '羞耻', vulnerability: '心软', inhibition: '抑制',
};

// Each rung pairs an audible change with a visible action at the same intensity.
const CUE_LADDERS = {
  positive: [
    '声线平实｜视线自然相接', '句尾略亮｜眼神稍亮', '应声更轻快｜眉尾抬起', '笑意进了尾音｜嘴角轻扬',
    '气音带笑｜眼尾弯起', '笑着把话接下去｜肩颈舒展', '字头跳亮｜手势跟上节拍', '笑声抢在回答前｜上身朝对方倾',
    '笑得要换一口气｜双手一下张开', '一开口就笑出声｜笑意漫过整张脸',
  ],
  negative: [
    '音色平直｜肩背自然', '句尾略沉｜视线停得稍短', '元音收窄｜下巴稍收', '回答压低半度｜目光偏离面前的人',
    '句间漏出细叹｜肩头松落', '字音像压在胸口｜眼神落到脚边', '起音发哑｜下颌绷着', '一句话断成两口气｜背脊失去支撑',
    '出声前先吞咽｜双臂贴紧身体', '声线塌成短促气音｜身体明显蜷紧',
  ],
  longing: [
    '招呼自然｜目光随对话转动', '应声略快｜先看一眼来人', '名字读得更轻｜眼神多留一瞬', '句末等着回答｜身子微微转近',
    '问候拖长半拍｜脚尖朝向对方', '声音贴近耳语｜手抬起又停下', '问完紧接着解释｜上身往前探', '叫名字时声线发颤｜手伸到半途才收回',
    '问句追着问句｜脚下先迈出半步', '叫名字叫到破音｜手指悬在对方衣袖边',
  ],
  anger: [
    '吐字松弛｜手掌自然摊开', '字尾收得利落｜嘴唇微抿', '重音落在反驳上｜下巴略抬', '辅音咬得更紧｜指腹压住掌心',
    '句尾突然截住｜下颌绷紧', '短句从齿间挤出｜视线钉住对方', '先压低再抬声｜指节逐一收紧', '断句像在质问｜肩背绷直',
    '重音突然拔高｜手掌重重落下', '音量冲破客套｜胸口起伏明显',
  ],
  grievance: [
    '叙述平稳｜眼神自然游移', '尾音轻轻下垂｜目光略低', '解释末尾放轻｜拇指擦过指侧', '句中停一下才说完｜视线挪开半寸',
    '提到旧事时声线发紧｜指尖拽住衣边', '像要吞回半句｜嘴角用力稳住', '鼻音压住下半句｜眼眶慢慢发热', '喉间哽一下才续上｜背过半张脸',
    '话串成压不平的鼻音｜眼泪在下眼睑打转', '哽得一句分成几截｜肩膀跟着换气发抖',
  ],
  shame: [
    '答话顺接｜目光自然', '首字轻一点｜眨眼略快', '首词低半度｜目光短暂掠开', '起句前漏一点气｜耳尖发热',
    '辅音轻轻打结｜手指碰一下衣缝', '第二个字短促地重起｜视线从眼睛滑到肩侧', '开口后急着换词｜指腹开始来回摩挲', '尾音忽然抬起又收住｜脸颊涨红并侧过脸',
    '两个开头都卡在喉咙｜抬手挡住半张脸', '张嘴几次才挤出声｜视线彻底躲开，指尖发颤',
  ],
  jealousy: [
    '复述平顺｜视线跟着说话人', '提名字时略重读｜视线跟过去一下', '问句尾音轻挑｜眉梢偏抬', '重复名字时放慢｜嘴角扯出短笑',
    '语气笑着却发紧｜眼神反复在两人之间移', '问得轻却追得紧｜手指轻叩身侧', '把名字咬得分明｜肩朝说话人转正', '带笑的追问忽然去掉笑意｜身体挡进视线之间',
    '问话带上明显酸意｜目光黏着两人的间距', '连着抛出追问｜嘴角的硬笑撑不住了',
  ],
  vulnerability: [
    '音色清楚｜姿态放松', '回答薄了一层力｜肩头略卸力', '尾音变软｜指尖渐松', '音量主动放低｜眼神抬起又落下',
    '吐露心事前先轻吸气｜手掌慢慢翻开', '嗓音透出气音｜眼睛寻着对方的反应', '一句分两口气说出｜手还停在原处试探', '说到请求时轻颤｜肩放下来，手掌半张',
    '请求出口时语速骤慢｜旧有防备在眼神里散开', '压低的声音仍明显发抖｜整个人向可信的人靠近',
  ],
  energy: [
    '声线清亮｜身体坐直', '回答从容｜手臂轻靠身侧', '字尾略短｜肩稍松', '声音减少起伏｜眼睑放低',
    '答完才长呼气｜重心靠向一侧', '一句话越说越轻｜眼睑几乎合上', '先吸足气才开口｜掌心撑住桌沿', '句中要歇一口气｜背脊塌下去',
    '嗓音只剩很薄一层｜连抬眼也费力', '一句话要停几次才说完｜手臂支着身体才坐稳',
  ],
  trust: [
    '应答安定｜双手自然可见', '回答稍作确认｜视线多停一拍', '回答前重复一个词｜肩背收紧一线', '句中留下核对用的停顿｜视线注意对方的手',
    '问句开始封闭｜一只手收回身侧', '字句带着试探性的重音｜上身往后让', '语气忽然变冷｜脚尖转向出口', '发问时咬紧最后一个字｜下意识拉开距离',
    '回答像当面核查｜手迅速收在身前', '语气硬断，逼对方说清｜退开并保持对视',
  ],
};

const EXTREME_DRIVES = {
  anger: ['怒火破防', '猛地截断寒暄，声音骤然顶高，指节攥白，当面点出哪句话越界。'],
  grievance: ['积怨决堤', '原想敷衍过去，一张口却哽咽失声，眼泪涌上来，脱口说出压了很久的那件事。'],
  longing: ['思念夺过话头', '话还没想好就脱口叫住对方，声音发颤，伸出的手来不及收，急切地问会不会再走。'],
  shame: ['羞耻当场卡壳', '霎时红透耳根，开口两次都打结，急着用手挡脸，连否认也颤着漏出心思。'],
  jealousy: ['醋意掀翻客套', '笑容陡然挂不住，猛地打断话头追问那个人是谁，眼睛紧盯对方的反应。'],
  vulnerability: ['防备骤然卸下', '原本撑住的声线忽然发抖，手指松开，直接说出平时咽回去的请求。'],
  arousal: ['唤醒冲过控制', '呼吸骤快，话抢在换气前冲出来，手部动作明显加快，必须停一瞬才接得上。'],
};

/** @param {CharacterPulseState} state @returns {ExtremeOverride[]} */
function collectExtremes({ affect, meta }) {
  const overrides = [];
  for (const [key, [title, directive]] of Object.entries(EXTREME_DRIVES)) {
    if (affect[key] >= 85) overrides.push({ key, title, directive });
  }
  if (affect.valence >= 75) overrides.push({
    key: 'valence', title: '喜悦压不住', directive: '一开口就笑出声，语速亮起来，身体猛然向前，立刻把好消息说透。',
  });
  if (affect.valence <= -72) overrides.push({
    key: 'valence', title: '低谷击穿硬撑', directive: '正在说的话突然断掉，肩背垮下去，开口只剩发哑的气音，承认自己撑不住。',
  });
  if (affect.energy <= 14) overrides.push({
    key: 'energy', title: '耗竭压垮姿态', directive: '话说到半截就虚下去，找东西撑住身体，大口换气后才挤出几个短字。',
  });
  if (affect.trust <= 14) overrides.push({
    key: 'trust', title: '信任骤然失守', directive: '话音蓦地冷硬，立刻抽身退开、收起手，盯着对方要求说清楚。',
  });
  if (meta.reunionPending && affect.longing >= 45) overrides.push({
    key: 'reunion', title: '重逢失序', directive: '认出来的一刻话头全乱，名字先于招呼冲出口，急急靠近又刹住，追问这次能留多久。',
  });
  return overrides;
}

/**
 * Interpolate a physical or vocal setting between evenly spaced anchors on a 100-point scale.
 * @param {number} value
 * @param {number[]} anchors
 * @returns {number}
 */
function interpolate(value, anchors) {
  const position = (value / 100) * (anchors.length - 1);
  const index = Math.min(Math.floor(position), anchors.length - 2);
  return anchors[index] + (anchors[index + 1] - anchors[index]) * (position - index);
}

/** @param {number} value @returns {string} */
function percent(value) {
  return `${value.toFixed(1)}%`;
}

/** @param {CharacterPulseState} state @param {number} inhibition @returns {number} */
function directness(state, inhibition) {
  return round1(state.traits.expressiveness * (1 - 0.32 * inhibition / 100));
}

/**
 * Compute live verbal and physical expression for all affect axes and personality traits.
 * @param {CharacterPulseState} state
 * @param {Date|number|string} [currentDate]
 * @returns {ExpressionMetrics}
 */
export function computeMicroExpressionMetrics(state, currentDate = new Date()) {
  return getMetrics(state, computeInhibition(state, currentDate).inhibition, computeDominantEmotion(state));
}

/**
 * @param {CharacterPulseState} state
 * @param {number} inhibition
 * @param {ReturnType<typeof computeDominantEmotion>} dominant
 * @returns {ExpressionMetrics}
 */
function getMetrics(state, inhibition, dominant) {
  const { affect: a, traits: t } = state;
  const openness = directness(state, inhibition);
  const restraint = 100 - openness;
  const negativity = (100 - a.valence) / 2;
  const speechFragmentation = round1(2 + 0.23 * a.shame + 0.20 * a.arousal + 0.13 * t.reactivity
    + 0.12 * (100 - a.energy) + 0.21 * negativity + 0.08 * restraint);
  const proactiveClinginess = round1(2 + 0.42 * a.longing + 0.13 * a.intimacy + 0.12 * t.attachment
    + 0.10 * a.jealousy + 0.11 * t.warmth + 0.10 * openness);
  const thornyDefensiveness = round1(2 + 0.24 * a.anger + 0.15 * a.grievance + 0.12 * a.jealousy
    + 0.12 * t.guard + 0.11 * t.dominance + 0.12 * (100 - a.trust) + 0.13 * inhibition);
  const softnessYield = round1(2 + 0.30 * a.vulnerability + 0.13 * a.trust + 0.12 * t.empathy
    + 0.11 * t.warmth + 0.10 * a.intimacy + 0.22 * openness);

  const axis = dominant.key === 'valence' ? (a.valence < 0 ? 'negative' : 'positive') : dominant.key;
  const intensity = dominant.intensity;
  const [voice, posture] = CUE_LADDERS[axis][Math.min(9, Math.floor(intensity / 10))].split('｜');
  const pause = round1(interpolate(speechFragmentation, [60, 120, 260, 465, 760]) + 2 * intensity);
  const gaze = round1(interpolate(openness, [190, 320, 515, 760, 1100]) + 2 * intensity);
  const breath = round1(interpolate(softnessYield, [50, 85, 153, 260, 440]));
  const release = round1(interpolate(thornyDefensiveness, [80, 115, 206, 380, 640]));
  const lean = round1(interpolate(proactiveClinginess, [0, 30, 110, 240, 420]));
  const vocalTone = `${voice}；起句空${pause}毫秒，尾音留${breath}毫秒气声。`;
  const eyeAndPostureCue = `${posture}；视线相接约${gaze}毫秒，拢指后${release}毫秒松手，重心前移${lean}毫米。`;

  const extremeOverrides = collectExtremes(state);
  const grounded = extremeOverrides.length === 0 && Object.keys(EXTREME_DRIVES).every((key) => a[key] < 65)
    && Math.abs(a.valence) < 65;
  const delivery = openness < 35 ? '嘴上收着，心思从视线、指尖和漏气的起句透出来。'
    : openness < 65 ? '先用体态露出一线情绪，跟一句说得出口的实话。'
      : '直接说出当下的感受，声线与动作跟着这句实话走。';
  const grounding = grounded ? '按日常音量与对话节奏接话，情绪落在小动作里。' : '';
  return { speechFragmentation, proactiveClinginess, thornyDefensiveness, softnessYield,
    vocalTone, eyeAndPostureCue, pacingDirective: `${grounding}${delivery}`, extremeOverrides };
}

/** @param {ExpressionMetrics} metrics @param {number} openness @returns {string} */
function formatRatios(metrics, openness) {
  return `句式停顿破碎度 ${percent(metrics.speechFragmentation)}｜主动粘人追问欲 ${percent(metrics.proactiveClinginess)}｜`
    + `带刺防御度 ${percent(metrics.thornyDefensiveness)}｜护甲心软度 ${percent(metrics.softnessYield)}\n`
    + `口是心非 ${percent(round1(100 - openness))}／直率 ${percent(openness)}。`;
}

/**
 * Build a line-budgeted prompt. Required headings travel with the lines they introduce.
 * @param {CharacterPulseState} state
 * @param {{currentDate?: Date|number|string, maxChars?: number}} [options]
 * @returns {string}
 */
export function buildDirectorPrompt(state, options = {}) {
  const currentDate = options.currentDate ?? new Date();
  const inhibition = computeInhibition(state, currentDate).inhibition;
  const dominant = computeDominantEmotion(state);
  return formatPrompt(state, dominant, inhibition, getMetrics(state, inhibition, dominant), options.maxChars);
}

/**
 * @param {CharacterPulseState} state
 * @param {ReturnType<typeof computeDominantEmotion>} dominant
 * @param {number} inhibition
 * @param {ExpressionMetrics} metrics
 * @param {number} [maxChars=1150]
 * @returns {string}
 */
function formatPrompt(state, dominant, inhibition, metrics, maxChars = 1150) {
  const limit = Math.max(0, Math.floor(Number.isFinite(maxChars) ? maxChars : 1150));
  const name = state.characterName.replace(/\s+/g, ' ').trim();
  const heading = `[心脉·实时情绪与具身表演导演 — ${name}]`;
  const extremes = metrics.extremeOverrides;
  const priority = extremes.length > 0 ? '[⚠️极端情绪最高优接管 · 打破日常克制]' : heading;
  if (priority.length > limit) return '';

  const { affect, profile } = state;
  const signals = Object.keys(AXIS_NAMES)
    .filter((key) => key !== 'inhibition' && key !== dominant.key &&
      (key === 'intimacy' || key === 'trust' || affect[key] !== (profile.baselines[key] ?? AFFECT_SPECS[key].defaultVal)))
    .map((key) => `${AXIS_NAMES[key]} ${affect[key]}`);
  const corePulse = `关系 ${STAGES[state.relationshipStage]}｜主导 ${AXIS_NAMES[dominant.key]} ${dominant.value}点（${dominant.zoneLabel}）｜抑制 ${inhibition}点`;
  const onset = extremes.length > 0 ? [priority, ...extremes.map(({ title, directive }) => `${title}：${directive}`)] : [];
  const lines = [
    ...onset, heading, `[核心情绪脉冲]\n${corePulse}`, signals.length ? `${signals.join('｜')}（点）` : '',
    `[定量表演配比]\n${formatRatios(metrics, directness(state, inhibition))}`,
    `[具身微表情与声线锚点]\n${metrics.vocalTone}`, metrics.eyeAndPostureCue, metrics.pacingDirective,
  ];
  const headingIndex = onset.length;
  const order = [0, headingIndex, ...(extremes.length ? extremes.map((_, i) => i + 1) : []),
    headingIndex + 1, headingIndex + 3, headingIndex + 4, headingIndex + 5, headingIndex + 6, headingIndex + 2];
  const included = new Set();
  let length = 0;
  for (const index of order) {
    if (!lines[index] || included.has(index)) continue;
    if ((index === headingIndex + 2 && !included.has(headingIndex + 1)) ||
        ((index === headingIndex + 5 || index === headingIndex + 6) && !included.has(headingIndex + 4))) continue;
    const required = lines[index].length + Number(included.size > 0);
    if (length + required > limit) continue;
    included.add(index);
    length += required;
  }
  return lines.filter((_, index) => included.has(index)).join('\n');
}

/**
 * Compute the HUD preview in a single pass using a shared time and inhibition calculation.
 * @param {CharacterPulseState} state
 * @param {Date|number|string} [currentDate]
 * @returns {{dominant: ReturnType<typeof computeDominantEmotion>, inhibitionReport: ReturnType<typeof computeInhibition>, metrics: ExpressionMetrics, activeExtremes: ExtremeOverride[], previewLines: string[], promptPreview: string}}
 */
export function buildLivePreviewSummary(state, currentDate = new Date()) {
  const dominant = computeDominantEmotion(state);
  const inhibitionReport = computeInhibition(state, currentDate);
  const { inhibition } = inhibitionReport;
  const metrics = getMetrics(state, inhibition, dominant);
  const activeExtremes = metrics.extremeOverrides;
  const previewLines = [
    ...activeExtremes.map(({ title, directive }) => `${title}：${directive}`),
    `${dominant.icon} ${dominant.label} ${dominant.value}点 · ${dominant.zoneLabel} · 抑制 ${inhibition}点`,
    ...formatRatios(metrics, directness(state, inhibition)).split('\n'),
    metrics.vocalTone, metrics.eyeAndPostureCue, metrics.pacingDirective,
  ];
  const promptPreview = formatPrompt(state, dominant, inhibition, metrics);
  return { dominant, inhibitionReport, metrics, activeExtremes, previewLines, promptPreview };
}
