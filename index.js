import { templateTickets, commitTemplate } from './adapters/templateEditor.js';
import { rememberTurn, pickFollowUp } from './core/conversationMemory.js';
/**
 * @fileoverview PsycheAtlas（心象图谱）SillyTavern 主控编排器。
 *
 * 严格遵循：
 * 1. 初始角色名录完全空白：未录入角色前绝不擅自预建角色，也不注入伪造属性；
 * 2. 一键录入或对话出现新角色时（若开启自动录入），读取角色卡与关联世界书构建五层心理画像；
 * 3. 生成前 `psycheAtlasIntercept` 仅做 0ms 纯本地导演指令编译与 `setExtensionPrompt` 注入，绝不阻塞主对话；
 * 4. 回复落地后在后台串行队列调用主力 API（或本地降级）提取事件线索与 LOTS 证据并执行 `stepPsycheTurn`，严格尊重单路径/整角色手动锁。
 */

import {
  createDefaultSettings,
  LONG_TERM_AFFECT_KEYS,
  isPlainObject,
  normalizeCharacterKey,
  normalizeCharacterProfile,
  normalizeSettings,
} from './core/schema.js';
import { stepPsycheTurn } from './core/adaptationEngine.js';
import { recomputeLotsDiscrepancies } from './core/narrativeLots.js';
import { buildDirectorPrompt, synthesizeLiveProjection } from './core/directorBuilder.js';
import {
  buildLivelinessTurnPlan,
  deriveMoodTag,
  extractInnerThoughtTag,
  selectAddressTerm,
  synthesizeDailyLifeSlice,
} from './core/livelinessEngine.js';
import { affectCandidates, syncLongTermAffectFromSources, narrativeChange, applyStoryChange } from './core/affectSyncEngine.js';
import { detectSceneContext, WORLD_TAG_LABELS } from './core/intimacyPrimitives.js';
import {
  applyFiveLayerBootstrap,
  applyLocalizedPrimitives,
  buildBootstrapCoreNarrativePrompt,
  buildBootstrapPsychMetricsPrompt,
  buildFiveLayerBootstrapPrompt,
  buildLiveProjectionPrompt,
  buildLocalizePrimitivesPrompt,
  buildNewCharacterDiscoveryPrompt,
  buildPrimitiveCompileBatches,
  buildTurnEvaluationPrompt,
  buildWorldBatchLocalizePrompt,
  cleanExtractedCharacterName,
  detectPresentCharacters,
  discoverLocalNewCharacters,
  estimateLocalTurnEvent,
  extractLocalFiveLayerBootstrap,
  mergeSocialNetworkUpdates,
  extractStoryProse,
  hasActivePresenceInProse,
  isLikelyNonPersonName,
  isValidPersonalName,
  mergeWorldLocalizedPrimitives,
  safeParseJson,
} from './core/aiExtractor.js';
import {
  clearMemoryBackend,
  deleteCharacterProfile as deleteCharacterStorage,
  exportAllBackup,
  getCharacterProfile,
  getChatLiveliness,
  getSettings,
  hasCharacterProfile,
  importAllBackup,
  listAllCharacters,
  saveCharacterProfile,
  saveChatLiveliness,
  saveSettings,
} from './adapters/storageIdb.js';
import {
  callAtlasLLM,
  fetchAvailableModels,
  testAtlasApiConnection,
} from './adapters/apiClient.js';
import {
  bindSTEvents,
  findWorldInfoForCharacter,
  getActiveCharacterIdentity,
  getSTContext,
  getCurrentChatIdentity,
  getCurrentChatKey,
  getRecentMessages,
  getSTExtensionContainer,
  injectDirectorPrompt,
  inspectWorldInfo as inspectSTWorldInfo,
  loadAllActiveWorldInfoEntries,
  readCharacterLoreText,
  readHostVariables,
  writeHostNumber,
} from './adapters/stBridge.js';
import { forceOpenAndResetModal, mountFloatingModal, resetFloatingOrbPosition } from './ui/floatingModal.js';
import { mountSettingsDrawer } from './ui/settingsDrawer.js';

const UI_VERSION = '2.4.0';

const playerName = () => getSTContext()?.name1 || '';
function blockKey(value) {
  return cleanExtractedCharacterName(String(value || '').normalize('NFKC')).toLowerCase().replace(/\s+/g,'');
}
function blocked(value, settings = runtime.settings) {
  const names = typeof value === 'string' ? [value] :
    [value?.characterName, value?.name, ...(value?.aliases || [])];
  return settings.blockedNames.some(b => names.some(n => n && blockKey(n) === blockKey(b)));
}

function allowedEntries(entries) {
  return entries.filter(e => ![e.comment,...(e.keys || []),...(e.keysecondary || [])].some(k=>k && blocked(k)));
}

function memoryInput(messages, actors, summary = '') {
  const last = messages.at(-1);
  const user = messages.slice(-2).reverse().find(m => m.role === 'user');
  const text = user ? extractStoryProse(user.content) : '';
  const addressed = actors.filter(p => text.includes(p.characterName));
  return { text, summary, story: last?.role === 'assistant' ? extractStoryProse(last.content) : '',
    owners: (addressed.length ? addressed : actors).map(p => p.characterKey),
    sourceId: user ? 'u' + (user.messageIndex ?? '') + makeTurnEventId(user) : '' };
}

async function storeMemory(chatKey, input) {
  const cur = await getChatLiveliness(chatKey);
  const next = rememberTurn(cur, input);
  if (JSON.stringify(next) !== JSON.stringify(cur)) {
    await saveChatLiveliness(chatKey, next);
    notifyListeners();
  }
}

function makeTurnEventId(lastMsg) {
  const raw = String(lastMsg?.content || '');
  const prose = extractStoryProse(raw) || raw;
  let hash = 2166136261;
  for (let i = 0; i < prose.length; i += 1) {
    hash ^= prose.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16);
  const ts = typeof lastMsg?.timestamp === 'number' && lastMsg.timestamp > 0 ? lastMsg.timestamp : 0;
  const suffix = ts || (lastMsg?.messageIndex != null ? 'i' + lastMsg.messageIndex : '');
  return `evt_${prose.length}_${hex}${suffix ? `_${suffix}` : ''}`;
}

const runtime = {
  initialized: false,
  settingsLoaded: false,
  settings: createDefaultSettings(),
  currentChatKey: 'default_chat',
  activeCharacterKey: null,
  activeProfile: null,
  lastInjectedPrompt: '',
  lastInjectionMeta: null,
  lastLivelinessTrace: null,
  statusMessage: 'PsycheAtlas 心象图谱已就绪（按当前聊天自动隔离，初始名录为空）',
  lastError: null,
  /** @type {Promise<any>} */
  serialQueue: Promise.resolve(),
  /** @type {Set<(snapshot: Record<string, any>) => void>} */
  listeners: new Set(),
  /** @type {(() => void) | null} */
  unbindEvents: null,
  /** @type {(() => void) | null} */
  stopDomWatcher: null,
};

function syncCoexistenceFlags(enabled) {
  if (typeof globalThis !== 'undefined') {
    globalThis.__PSYCHE_ATLAS_ACTIVE__ = Boolean(enabled);
    globalThis.__HUMAN_PULSE_ACTIVE__ = Boolean(enabled);
  }
}

function enqueueTask(taskFn) {
  const next = runtime.serialQueue.then(() => taskFn());
  runtime.serialQueue = next.catch((err) => {
    console.warn('[PsycheAtlas] serial task caught error:', err);
  });
  return next;
}

export async function waitForAtlasQueue() {
  await runtime.serialQueue;
}

async function ensureSettings() {
  if (!runtime.settingsLoaded) {
    runtime.settings = await getSettings();
    runtime.settingsLoaded = true;
    syncCoexistenceFlags(runtime.settings.enabled);
    notifyListeners();
  }
  return runtime.settings;
}

function notifyListeners() {
  const snap = getRuntimeSnapshot();
  for (const fn of runtime.listeners) {
    try {
      fn(snap);
    } catch {
      // ignore listener errors
    }
  }
}

export function getRuntimeSnapshot() {
  const chatIdentity = getCurrentChatIdentity();
  const here = runtime.currentChatKey === chatIdentity.chatKey;
  return {
    initialized: runtime.initialized,
    settings: normalizeSettings(runtime.settings),
    chatKey: chatIdentity.chatKey,
    chatIdentity,
    activeCharacterKey: here ? runtime.activeCharacterKey : null,
    activeProfile: here && runtime.activeProfile ? normalizeCharacterProfile(runtime.activeProfile) : null,
    lastInjectedPrompt: here ? runtime.lastInjectedPrompt : '',
    lastInjectionMeta: here ? runtime.lastInjectionMeta : null,
    lastLivelinessTrace: here ? runtime.lastLivelinessTrace : null,
    statusMessage: runtime.statusMessage,
    lastError: runtime.lastError,
  };
}

export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  runtime.listeners.add(listener);
  return () => runtime.listeners.delete(listener);
}

function clearInjection() {
  runtime.activeCharacterKey = null;
  runtime.activeProfile = null;
  runtime.lastInjectedPrompt = '';
  runtime.lastInjectionMeta = null;
  runtime.activeBlocks = null;
  runtime.lastLivelinessTrace = null;
  injectDirectorPrompt('', 1);
}

function alignAffect(profile, sync) {
  const locks = new Set(profile.manualLocks?.lockedPaths);
  const rapport = { ...profile.rapport };
  const affect = sync.longTermAffect;
  for (const [axis, mirror] of [['affection', 'intimacy'], ['dependence', 'dependence']]) {
    if (sync.syncedCoreKeys.includes(axis) && !locks.has('rapport') && !locks.has('rapport.' + mirror)) {
      rapport[mirror] = affect[axis];
    }
  }
  const next = { ...profile, longTermAffect: affect, rapport };
  if (!profile.liveProjection.manualOverride && LONG_TERM_AFFECT_KEYS.some(k => affect[k] !== profile.longTermAffect[k])) {
    const { innerThought, nextBehavior } = synthesizeLiveProjection(next);
    next.liveProjection = { innerThought, nextBehavior, updatedAt: Date.now(), source: 'local', manualOverride: false };
  }
  return next;
}

function syncLiveInjectionIfActive(savedProfile) {
  if (!savedProfile) return;
  const curChatKey = getCurrentChatKey();
  if (savedProfile.chatKey !== curChatKey || runtime.currentChatKey !== curChatKey) return;
  const group = runtime.activeBlocks;
  if (runtime.activeCharacterKey !== savedProfile.characterKey && !group?.has(savedProfile.characterKey)) return;
  if (runtime.activeCharacterKey === savedProfile.characterKey) runtime.activeProfile = savedProfile;
  if (!runtime.settings.enabled) {
    injectDirectorPrompt('', 1);
    return;
  }
  const recent = getRecentMessages(4);
  const recentText = recent.map((m) => m.content).join('\n');
  const count = group?.size || 1;
  const block = buildDirectorPrompt(savedProfile, {
    maxChars: Math.floor((runtime.settings.maxPromptChars - (count - 1) * 2) / count), recentText,
  });
  if (group) group.set(savedProfile.characterKey, block);
  const promptText = group ? [...group.values()].join('\n\n').slice(0, runtime.settings.maxPromptChars) : block;
  const injectedOk = injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
  runtime.lastInjectionMeta = {
    ok: injectedOk,
    chars: promptText.length,
    targets: group ? runtime.lastInjectionMeta.targets : [savedProfile.characterName],
    depth: 1,
    injectedAt: Date.now(),
    trigger: 'sync',
  };
}

/**
 * 校验候选新角色是否确实在当前对话纯正文中真正在场说话或行动（剥离思考块/状态栏，严禁把路过提及的缺席人物写入名录）。
 */
function isCandidateEvidencedInDialogue(cand, messages) {
  const name = typeof cand?.name === 'string' ? cand.name.trim() : '';
  if (!name) return false;
  const aliases = Array.isArray(cand?.aliases) ? cand.aliases.filter((a) => typeof a === 'string' && a.trim()) : [];
  const prose = (Array.isArray(messages) ? messages : [])
    .map((m) => extractStoryProse(String(m?.content || '')))
    .filter(Boolean)
    .join('\n');
  if (!prose) return false;
  return hasActivePresenceInProse(name, prose, aliases);
}

/**
 * 双通道并行拆包 AI 建档（使用 useJsonMode:false 避免中转站/思考模型拦截 json_object）：
 * - 通道 1：全面性格底色 + 第4层叙事身份 + 第5层生态5P与微系统社会关系网络 + 称呼习惯
 * - 通道 2：第1层气质 + 第2层HEXACO + 第3层适应机制 + LOTS 证据
 */
async function runSplitAIBootstrap(settings, characterName, primaryLore, relatedLore) {
  const bootTimeout = settings.api.timeoutMs;
  const p1Msgs = buildBootstrapCoreNarrativePrompt(characterName, primaryLore, relatedLore);
  const p2Msgs = buildBootstrapPsychMetricsPrompt(characterName, primaryLore);

  const [r1, r2] = await Promise.all([
    callAtlasLLM(settings, p1Msgs, { timeoutMs: bootTimeout, maxTokens: 4200, useJsonMode: false }),
    primaryLore
      ? callAtlasLLM(settings, p2Msgs, { timeoutMs: bootTimeout, maxTokens: 2600, useJsonMode: false })
      : Promise.resolve({ ok: false, content: '', error: '' }),
  ]);

  const combined = {};
  const errors = [];
  let okParts = 0;

  const unwrapObj = (obj) => {
    if (!isPlainObject(obj)) return null;
    if (isPlainObject(obj.profile) && !obj.immutableCore && !obj.layer1_temperament) return obj.profile;
    if (isPlainObject(obj.data) && !obj.immutableCore && !obj.layer1_temperament) return obj.data;
    if (isPlainObject(obj.result) && !obj.immutableCore && !obj.layer1_temperament) return obj.result;
    return obj;
  };

  if (r1.ok) {
    const p1 = safeParseJson(r1.content);
    const d1 = p1.ok ? unwrapObj(p1.data) : null;
    const hasP1Content =
      Boolean(d1) &&
      (Boolean(d1.immutableCore) ||
        isPlainObject(d1.layer4_narrative) ||
        isPlainObject(d1.layer5_ecology5p) ||
        Array.isArray(d1.socialNetwork) ||
        isPlainObject(d1.rapport));
    if (hasP1Content) {
      Object.assign(combined, d1);
      okParts += 1;
    } else {
      errors.push(`底色/叙事/关系网解析失败(${p1.error || '返回空对象'})`);
    }
  } else if (r1.error) {
    errors.push(`底色/叙事/关系网：${r1.error}`);
  }

  if (r2.ok) {
    const p2 = safeParseJson(r2.content);
    const d2 = p2.ok ? unwrapObj(p2.data) : null;
    const hasP2Content =
      Boolean(d2) &&
      (isPlainObject(d2.layer1_temperament) ||
        isPlainObject(d2.layer2_traits) ||
        isPlainObject(d2.layer3_adaptations) ||
        isPlainObject(d2.lots));
    if (hasP2Content) {
      if (isPlainObject(d2.layer1_temperament)) combined.layer1_temperament = d2.layer1_temperament;
      if (isPlainObject(d2.layer2_traits)) combined.layer2_traits = d2.layer2_traits;
      if (isPlainObject(d2.layer3_adaptations)) combined.layer3_adaptations = d2.layer3_adaptations;
      if (isPlainObject(d2.lots)) combined.lots = d2.lots;
      okParts += 1;
    } else {
      errors.push(`心理参数解析失败(${p2.error || '返回空对象'})`);
    }
  } else if (r2.error) {
    errors.push(`心理参数：${r2.error}`);
  }

  return {
    payload: okParts > 0 ? combined : null,
    okParts,
    aiError: errors.join('；'),
  };
}

// A late model response must not recreate a deleted profile or replace its namesake.
async function readLiveTarget(key, chatKey, original = null) {
  const latest = await getCharacterProfile(key, { chatKey, requireExisting: true });
  if (!latest || chatKey !== getCurrentChatKey()) return null;
  if (original && original.meta.createdAt !== latest.meta.createdAt) return null;
  return latest;
}

function staleTarget() {
  return { ok: false, skipped: true, profile: null, message: '人物或会话已改变，已丢弃旧结果' };
}

/**
 * 纯世界书比对：为指定人物完善五层现代心理学画像（绝不读取酒馆角色卡正文）。
 * @param {string | null} [characterKeyOverride]
 * @param {boolean} [force=false]
 * @param {{ aliases?: string[], dialogueExcerpt?: string, chatKey?: string, automatic?: boolean }} [extraContext={}]
 */
export async function bootstrapCharacter(characterKeyOverride = null, force = false, extraContext = {}) {
  const chatKey = extraContext?.chatKey || getCurrentChatKey();
  const targetKey = normalizeCharacterKey(characterKeyOverride || runtime.activeCharacterKey || '');
  if (!targetKey || targetKey === 'default_character') {
    return { ok: false, message: '未选中有效人物，无法比对世界书', profile: null };
  }

  const runCore = async () => {
    const settings = await ensureSettings();
    const profile = await readLiveTarget(targetKey, chatKey);
    if (!profile) return staleTarget();
    if (extraContext.automatic && blocked(profile)) return staleTarget();

    if (profile.manualLocks?.characterLocked) {
      return { ok: false, skipped: true, message: '人物已锁定，请先解除整人锁再比对世界书', profile };
    }
    if (!force && profile.meta.bootstrappedAt !== null) {
      return { ok: true, skipped: true, message: '该人物已完成五层心理建档', profile };
    }

    const lore = await readCharacterLoreText({
      characterKey: targetKey,
      characterName: profile.characterName,
      filterEntries: extraContext.automatic ? allowedEntries : undefined,
      aliases: Array.isArray(extraContext?.aliases) ? extraContext.aliases : [],
    });
    const excerpt =
      typeof extraContext?.dialogueExcerpt === 'string' && extraContext.dialogueExcerpt.trim()
        ? `【出场对话摘录】\n${extraContext.dialogueExcerpt.trim()}`
        : '';
    // 严格只用本人主词条（primaryText）提取性格底色与第1~4层，关联他人词条（relatedText）单独隔离防串人！
    const primaryLore = [lore?.primaryText || '', excerpt].filter(Boolean).join('\n\n').slice(0, 7500);
    const relatedLore = (lore?.relatedText || '').slice(0, 2200);

    if (chatKey !== getCurrentChatKey() || (extraContext.automatic && blocked(profile))) return staleTarget();
    if (!primaryLore && !relatedLore) {
      const savedPlain = await readLiveTarget(targetKey, chatKey, profile);
      if (!savedPlain) return staleTarget();
      syncLiveInjectionIfActive(savedPlain);
      runtime.statusMessage =
        lore?.totalWorldEntries === 0
          ? `未检测到已启用的世界书（已保留「${profile.characterName}」默认档案）`
          : `在 ${lore.totalWorldEntries} 条世界书中未检索到「${profile.characterName}」相关词条`;
      notifyListeners();
      return {
        ok: false,
        message: runtime.statusMessage,
        profile: savedPlain,
      };
    }

    const nowMs = Date.now();
    let payload = null;
    /** @type {'ai' | 'local'} */
    let source = 'local';
    let aiError = '';

    if (settings.api.baseUrl && settings.api.model) {
      const splitRes = await runSplitAIBootstrap(
        settings,
        profile.characterName || lore.characterName,
        primaryLore,
        relatedLore,
      );
      if (splitRes.payload) {
        payload = splitRes.payload;
        source = 'ai';
        if (splitRes.aiError) aiError = splitRes.aiError;
      } else {
        aiError = splitRes.aiError || 'AI接口请求失败';
      }
    } else {
      aiError = '未配置主力API（请在设置页填写 Base URL、Key 与模型名）';
    }

    // 本地离线提取器绝不读取关联他人词条的性格，只从 primaryLore 提取本人特征，并用 relatedLore 梳理社会网络
    if (!payload && (primaryLore || relatedLore)) {
      payload = extractLocalFiveLayerBootstrap(
        profile.characterName || lore.characterName,
        primaryLore,
        relatedLore,
      );
      source = 'local';
    }

    // 重新读取最新档案合并，防止等待 AI 期间用户的手动锁定/编辑被旧快照覆盖
    const latestProfile = await readLiveTarget(targetKey, chatKey, profile);
    if (!latestProfile) return staleTarget();
    if (latestProfile.manualLocks?.characterLocked) {
      return { ok: false, skipped: true, message: '人物已锁定，未覆盖档案', profile: latestProfile };
    }
    if (extraContext.automatic && blocked(latestProfile)) return staleTarget();
    const merged = payload ? applyFiveLayerBootstrap(latestProfile, payload, { now: nowMs, source, lore: primaryLore, player: playerName() }) : latestProfile;
    if (!merged.liveProjection?.manualOverride) {
      const proj = synthesizeLiveProjection(merged);
      merged.liveProjection = {
        innerThought: proj.innerThought,
        nextBehavior: proj.nextBehavior,
        updatedAt: nowMs,
        source: 'local',
        manualOverride: false,
      };
    }
    const wasBootstrapped = profile.meta.bootstrappedAt !== null;
    const saved = await saveCharacterProfile(targetKey, merged, chatKey);
    syncLiveInjectionIfActive(saved);
    runtime.lastError = aiError || null;
    const socialCount = Array.isArray(saved.layer5_ecology5p?.socialNetwork)
      ? saved.layer5_ecology5p.socialNetwork.length
      : 0;
    const bookInfo =
      lore?.primaryCount > 0
        ? lore.relatedCount > 0
          ? `命中主词条 ${lore.primaryCount} 条，已隔离 ${lore.relatedCount} 条关联他人词条防串人`
          : `命中主词条 ${lore.primaryCount} 条`
        : lore?.relatedCount > 0
          ? `无独立主词条，已隔离 ${lore.relatedCount} 条关联他人词条防串人`
          : '基于出场对话';
    const modeInfo =
      source === 'ai'
        ? `AI双通道填表成功 · 关系网 ${socialCount} 人${aiError ? `（部分降级：${aiError}）` : ''}`
        : `本地降级（${aiError}）· 关系网 ${socialCount} 人`;
    runtime.statusMessage = `已为「${saved.characterName}」完成五层建档（${bookInfo} · ${modeInfo} · ${saved.rapport.addressLadder.length} 个候选称呼）`;
    notifyListeners();

    // 首次建档时，若当前聊天尚未编译过世界观互动库且已配置主力 API，在后台顺手编译一次（整张角色卡/聊天仅编译一次，所有人物共享）
    if (!wasBootstrapped && settings.api.baseUrl && settings.api.model) {
      getChatLiveliness(chatKey)
        .then((cl) => {
          if (!Array.isArray(cl.worldPrimitives) || cl.worldPrimitives.length === 0) {
            compileChatWorldPrimitives({ chatKey, loreTextOverride: primaryLore || relatedLore }).catch(() => {});
          }
        })
        .catch(() => {});
    }

    return { ok: true, source, aiError, socialCount, message: runtime.statusMessage, profile: saved };
  };

  // 手动点击「比对世界书完善」时直接执行，绝不被后台轮次队列阻塞
  return force ? runCore() : enqueueTask(runCore);
}

/**
 * 聊天/世界观级一次性本地化编译（每个聊天只需编译一次，所有角色共享）：
 * - 拆分为 3 个 12 条的轻量小批次（共 36 条），单批 45s 超时 + 纯文本 JSON（绕开中转 json_object 卡死）；
 * - 网络请求在 serialQueue 之外执行，绝不阻塞正常对话；
 * - 即使后面某批超时，前面已成功的批次依然完整落盘保存。
 *
 * @param {{ chatKey?: string, loreTextOverride?: string, onProgress?: (done: number, total: number, count: number) => void }} [options={}]
 */
export async function compileChatWorldPrimitives(options = {}) {
  const chatKey = options?.chatKey || getCurrentChatKey();
  if (chatKey !== getCurrentChatKey() && !options.loreTextOverride) {
    return { ok: false, count: 0, message: '当前会话已改变，请重新编译' };
  }
  const capturedRecentText = (chatKey === getCurrentChatKey() ? getRecentMessages(4) : []).map((m) => m.content).join('\n');
  const settings = await ensureSettings();

  if (!settings.api.baseUrl || !settings.api.model) {
    return {
      ok: false,
      count: 0,
      worldTag: 'universal',
      message: '未配置主力 API，运行时将直接使用内置 72 条通用去道具化原语库',
    };
  }

  let loreText = typeof options?.loreTextOverride === 'string' ? options.loreTextOverride : '';
  if (!loreText) {
    try {
      const entries = allowedEntries(await loadAllActiveWorldInfoEntries());
      loreText = entries
        .slice(0, 8)
        .map((e) => `${e.comment || ''}: ${e.content || ''}`)
        .join('\n')
        .slice(0, 1500);
    } catch {
      loreText = '';
    }
  }

  const curChatLive = await getChatLiveliness(chatKey);
  const sceneCtx = detectSceneContext({
    worldText: loreText,
    recentText: capturedRecentText,
    worldTagOverride: settings.liveliness?.worldTagOverride || 'auto',
    fallbackWorldTag: curChatLive.worldPrimitivesMeta?.worldTag || '',
  });

  const batches = buildPrimitiveCompileBatches(12, 3);
  let accumulated = [];
  let lastError = '';

  for (let i = 0; i < batches.length; i += 1) {
    if (typeof options?.onProgress === 'function') {
      try {
        options.onProgress(i, batches.length, accumulated.length);
      } catch {
        // ignore
      }
    }
    const msgs = buildWorldBatchLocalizePrompt(loreText, sceneCtx.worldTag, batches[i]);
    const llmRes = await callAtlasLLM(settings, msgs, {
      timeoutMs: settings.api.timeoutMs,
      maxTokens: 1600,
      useJsonMode: false,
    });
    if (!llmRes.ok) {
      lastError = llmRes.error || '接口请求失败';
      continue;
    }
    const parsed = safeParseJson(llmRes.content);
    if (!parsed.ok || !isPlainObject(parsed.data)) {
      lastError = '模型返回格式非有效 JSON';
      continue;
    }
    const merged = mergeWorldLocalizedPrimitives(accumulated, parsed.data, { worldTag: sceneCtx.worldTag });
    accumulated = merged.list;
    if (typeof options?.onProgress === 'function') {
      try {
        options.onProgress(i + 1, batches.length, accumulated.length);
      } catch {
        // ignore
      }
    }
  }

  if (accumulated.length === 0) {
    const msg = `世界观编译未成功（${lastError || '接口无响应'}），已自动回退 72 条内置通用原语库`;
    runtime.lastError = lastError || msg;
    notifyListeners();
    return { ok: false, count: 0, worldTag: sceneCtx.worldTag, message: msg };
  }

  const nowMs = Date.now();
  await enqueueTask(async () => {
    const latestLive = await getChatLiveliness(chatKey);
    await saveChatLiveliness(chatKey, {
      ...latestLive,
      worldPrimitives: accumulated,
      worldPrimitivesMeta: {
        worldTag: sceneCtx.worldTag,
        compiledAt: nowMs,
        count: accumulated.length,
      },
    });
  });

  const wLabel = WORLD_TAG_LABELS[sceneCtx.worldTag] || sceneCtx.worldTag;
  const partialNote = lastError ? '（部分批次超时已保留成功条目）' : '';
  const msg = `已为当前聊天编译 ${accumulated.length} 条${wLabel}专属互动变体，全角色共享${partialNote}`;
  runtime.statusMessage = msg;
  runtime.lastError = null;
  notifyListeners();
  return { ok: true, count: accumulated.length, worldTag: sceneCtx.worldTag, message: msg };
}

/** 兼容旧调用别名：统一走聊天级世界观一次编译 */
export async function compileCharacterPrimitives(_characterKeyOverride = null, options = {}) {
  return compileChatWorldPrimitives(options);
}

/**
 * 同步当前聊天会话：自动切换当前聊天隔离空间，清空旧会话缓存，绝不读取角色卡到界面！
 */
export async function syncCurrentChat() {
  try {
    await ensureSettings();
    const chatKey = getCurrentChatKey();
    const changed = runtime.currentChatKey !== chatKey;
    runtime.currentChatKey = chatKey;

    if (changed) {
      clearInjection();
    }

    const chars = await listAllCharacters(chatKey);
    if (chatKey !== getCurrentChatKey()) return { chatKey, characters: chars };
    if (runtime.activeCharacterKey) {
      const stillExists = chars.find((c) => c.characterKey === runtime.activeCharacterKey) || null;
      runtime.activeProfile = stillExists;
      if (!stillExists) {
        clearInjection();
      }
    }
    notifyListeners();
    return { chatKey, characters: chars };
  } catch (err) {
    console.warn('[PsycheAtlas] syncCurrentChat error:', err);
    return { chatKey: runtime.currentChatKey, characters: [] };
  }
}

/**
 * 手动录入任意新角色档案到当前聊天空间（可选仅比对世界书完善五层画像）。
 */
export async function ensureCharacterProfile(characterKeyOrName, displayName = '', options = {}) {
  const chatKey = options?.chatKey || getCurrentChatKey();
  const key = normalizeCharacterKey(characterKeyOrName || displayName);
  const profile = await getCharacterProfile(key, {
    chatKey,
    characterName: displayName || key,
    characterId: key,
  });
  let saved = await saveCharacterProfile(key, profile, chatKey);
  if (options?.readWorldInfo === true) {
    const boot = await bootstrapCharacter(saved.characterKey, true, { chatKey });
    if (boot.profile) saved = boot.profile;
  } else {
    runtime.statusMessage = `已录入人物「${saved.characterName}」，点进卡片即可查看五层属性`;
    notifyListeners();
  }
  return saved;
}

/**
 * 从当前聊天名录中删除指定角色。
 */
export async function deleteCharacterProfile(characterKey, chatKeyOverride = null) {
  const chatKey = chatKeyOverride || getCurrentChatKey();
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await deleteCharacterStorage(key, chatKey);
    if (runtime.currentChatKey === chatKey && (runtime.activeCharacterKey === key || runtime.activeBlocks?.has(key))) {
      clearInjection();
    }
    runtime.statusMessage = '已移除该人物档案';
    notifyListeners();
    return true;
  });
}

/**
 * SillyTavern 生成前同步拦截器（完全脱离单一角色卡束缚，确保已记录人物内容随每一轮消息注入影响输出）。
 */
export async function psycheAtlasIntercept(chat, contextSize, abort, type) {
  void contextSize;
  void abort;
  try {
    if (type === 'quiet') return;
    const startChat = getCurrentChatKey();
    await runtime.flushEditor?.();
    if (startChat !== getCurrentChatKey()) return;
    const settings = await ensureSettings();
    syncCoexistenceFlags(settings.enabled);

    if (!settings.enabled) {
      clearInjection();
      return;
    }

    const chatKey = getCurrentChatKey();
    if (runtime.currentChatKey !== chatKey) clearInjection();
    runtime.currentChatKey = chatKey;
    const stale = () => getCurrentChatKey() !== chatKey || !runtime.settings.enabled;

    const rawMsgs = Array.isArray(chat) && chat.length > 0 ? chat.slice(-6) : getRecentMessages(6);
    const normalizedMsgs = rawMsgs
      .map((m) => ({
        role: m?.is_user === true || m?.role === 'user' ? 'user' : 'assistant',
        name: typeof m?.name === 'string' ? m.name.trim() : '',
        content: typeof m?.mes === 'string' ? m.mes.trim() : typeof m?.content === 'string' ? m.content.trim() : '',
      }))
      .filter((m) => m.content);
    const recentText = normalizedMsgs.map((m) => extractStoryProse(m.content)).join('\n');

    let allEnrolled = (await listAllCharacters(chatKey)).filter(p => !blocked(p));

    // 若开启新人物自动识别导入：在发送前先用本地世界书比对，仅当新人物确实在对话中出场才建档
    if (settings.autoEnrollOnChat && normalizedMsgs.length > 0) {
      const worldEntries = allowedEntries(await loadAllActiveWorldInfoEntries());
      if (stale()) return;
      const newlyDiscovered = discoverLocalNewCharacters(normalizedMsgs, allEnrolled, worldEntries).filter((c) =>
        !blocked(c) && isCandidateEvidencedInDialogue(c, normalizedMsgs),
      );
      for (const cand of newlyDiscovered.slice(0, 2)) {
        const key = normalizeCharacterKey(cand.name);
        if (await hasCharacterProfile(key, chatKey)) continue;
        let prof = await getCharacterProfile(key, { chatKey, characterName: cand.name, characterId: key });
        const matched = findWorldInfoForCharacter(cand.name, worldEntries, cand.aliases);
        const seedText = [matched.primaryLoreText, cand.dialogueExcerpt].filter(Boolean).join('\n\n');
        if (seedText) {
          const localPayload = extractLocalFiveLayerBootstrap(cand.name, seedText);
          prof = applyFiveLayerBootstrap(prof, localPayload, { now: Date.now(), source: 'local', lore: seedText, player: playerName() });
        }
        if (blocked(cand) || stale()) continue;
        await saveCharacterProfile(key, prof, chatKey);
        if (settings.api.baseUrl && settings.api.model) {
          bootstrapCharacter(key, true, {
            automatic: true,
            chatKey,
            aliases: cand.aliases,
            dialogueExcerpt: cand.dialogueExcerpt,
          }).catch(() => {});
        }
      }
      if (newlyDiscovered.length > 0) {
        allEnrolled = (await listAllCharacters(chatKey)).filter(p=>!blocked(p));
      }
    }

    if (stale()) return;
    if (allEnrolled.length === 0) {
      clearInjection();
      notifyListeners();
      return;
    }

    // 严格只注入当前场景（最近 2 条正文）中真正在场的人物，不在场的人物绝不注入提示词！
    const present = detectPresentCharacters(normalizedMsgs, allEnrolled, '', { strictCurrentScene: true });
    // Some chat-completion adapters drop speaker names. Recover only an actual
    // recent direct speaker from this chat, never the last profile viewed in the UI.
    if (!present.length && normalizedMsgs.at(-1)?.role === 'user') {
      const card = getActiveCharacterIdentity();
      const speaker = getRecentMessages(2).find(m => m.role === 'assistant' && m.name === card?.characterName);
      const direct = speaker && allEnrolled.find(p => p.characterName === speaker.name);
      if (direct && (await readHostVariables()).singleName === speaker.name) present.push(direct);
    }
    if (present.length === 0) {
      clearInjection();
      runtime.lastInjectionMeta = {
        ok: true,
        chars: 0,
        targets: [],
        depth: 1,
        injectedAt: Date.now(),
        trigger: 'intercept_empty',
      };
      runtime.statusMessage = '当前场景无已入库人物在场，已跳过注入';
      notifyListeners();
      return;
    }

    // 防止在异步等待期间用户切换到了别的聊天
    if (stale()) return;

    const targets = present.slice(0, 2);
    const nowMs = Date.now();
    const todayStr = new Date(nowMs).toISOString().slice(0, 10);
    const hostVariables = await readHostVariables();
    if (stale()) return;
    const rawHistory = getRecentMessages(6);

    // 生成前先对在场人物执行角色卡/状态栏长期属性实时同步（有则同步，无则保持自主演化）
    for (const prof of targets) {
      if (blocked(prof) || prof.manualLocks?.characterLocked) continue;
      const syncRes = syncLongTermAffectFromSources(prof, {
        hostVariables,
        recentMessages: rawHistory.length ? rawHistory : normalizedMsgs,
        nowMs,
      });
      if (JSON.stringify(prof.longTermAffect) !== JSON.stringify(syncRes.longTermAffect)) {
        Object.assign(prof, alignAffect(prof, syncRes));
        await saveCharacterProfile(prof.characterKey, prof, chatKey);
      }
    }

    const primaryTarget = targets[0];
    let savePrimary = false;
    if (!primaryTarget.manualLocks?.characterLocked &&
        (!primaryTarget.rapport?.lifeSlice?.text || primaryTarget.rapport.lifeSlice.date !== todayStr)) {
      savePrimary = true;
      primaryTarget.rapport = {
        ...primaryTarget.rapport,
        lifeSlice: synthesizeDailyLifeSlice(primaryTarget, todayStr),
      };
    }

    // 多 NPC 同场时每轮最多只给主活跃角色发一次统一冲动（含亲密互动与逃生舱）；重刷(swipe)时自动重掷
    const input = memoryInput(rawHistory.length ? rawHistory : normalizedMsgs, targets);
    const savedLive = await getChatLiveliness(chatKey);
    const chatLive = settings.liveliness.enabled ? rememberTurn(savedLive, input) : savedLive;
    const worldContextHint = [
      primaryTarget.localizedPrimitivesMeta?.worldTag || '',
      primaryTarget.layer5_ecology5p?.ecology?.microsystem || '',
      primaryTarget.layer5_ecology5p?.ecology?.macrosystem || '',
      primaryTarget.immutableCore?.summary || '',
    ]
      .filter(Boolean)
      .join('\n');
    const livePlan = buildLivelinessTurnPlan(primaryTarget, chatLive, settings, {
      topic: input.text, sourceId: input.sourceId,
      nowMs,
      isSwipe: type === 'swipe',
      worldText: worldContextHint,
      recentText,
    });
    const followOptions = { nowMs, topic:input.text, sourceId:input.sourceId,
      isSwipe:type==='swipe', realTime:settings.liveliness.timeSource === 'real' };
    const secondary = targets[1];
    const secondFollow = secondary && livePlan.enabled && !livePlan.impulse.recalledMemory &&
      livePlan.sceneContext?.tensionLevel <= 3 && secondary.layer3_adaptations.state.tension < 75
      ? pickFollowUp(chatLive, secondary.characterKey, followOptions, livePlan.turnIndex) : null;
    if (!primaryTarget.manualLocks?.characterLocked && livePlan.addressChoice?.term && livePlan.addressChoice.term !== primaryTarget.rapport?.lastAddressTerm) {
      primaryTarget.rapport = { ...primaryTarget.rapport, lastAddressTerm: livePlan.addressChoice.term };
      savePrimary = true;
    }
    if (savePrimary) await saveCharacterProfile(primaryTarget.characterKey, primaryTarget, chatKey);
    if (stale()) return;

    const perBudget = Math.floor((settings.maxPromptChars - (targets.length - 1) * 2) / targets.length);
    const blocks = targets
      .map((prof, idx) => {
        if (idx === 0) {
          return buildDirectorPrompt(prof, {
            maxChars: perBudget,
            recentText,
            livelinessPlan: livePlan,
          });
        }
        // 多角色同场时，次要角色必须独立计算自身气场与称呼，绝不复用主角色的 moodInfo/addressChoice
        const ownMood = deriveMoodTag(prof);
        const ownAddr = selectAddressTerm(prof, ownMood);
        return buildDirectorPrompt(prof, {
          maxChars: perBudget,
          recentText,
          livelinessPlan: {
            ...livePlan,
            moodInfo: ownMood,
            addressChoice: ownAddr,
            impulse: secondFollow ? {triggered:true, promptLine:secondFollow.line, recalledMemory:secondFollow.memory} : { triggered: false, promptLine: '' },
          },
        });
      })
      .filter(Boolean);
    const promptText = blocks.join('\n\n').slice(0, settings.maxPromptChars);

    runtime.activeBlocks = targets.length > 1 ? new Map(targets.map((t, i) => [t.characterKey, blocks[i]])) : null;
    runtime.activeCharacterKey = primaryTarget.characterKey;
    runtime.activeProfile = primaryTarget;
    runtime.lastLivelinessTrace = {
      characterName: primaryTarget.characterName,
      moodLabel: livePlan.moodInfo?.label || '',
      addressTerm: livePlan.addressChoice?.term || '',
      sceneContext: livePlan.sceneContext || null,
      impulseTriggered: Boolean(livePlan.impulse?.triggered),
      impulseType: livePlan.impulse?.type || '',
      impulseLabel: livePlan.impulse?.label || '',
      impulsePrompt: livePlan.impulse?.promptLine || '',
      turnIndex: livePlan.turnIndex || chatLive.turnIndex,
    };
    if (stale() || targets.some(p=>blocked(p))) { clearInjection(); return; }
    const injectedOk = injectDirectorPrompt(promptText, 1);
    const planned = livePlan.nextChatLiveliness;
    const recalled = livePlan.impulse.recalledMemory || secondFollow?.memory;
    const cue = secondFollow?.line || livePlan.impulse.promptLine;
    const sent = recalled && injectedOk && promptText.includes(cue);
    if (recalled && !sent) {
      planned.casualMemories = chatLive.casualMemories;
      planned.nextRecallTurn = chatLive.nextRecallTurn;
      planned.impulse = chatLive.impulse;
    }
    if (secondFollow && sent) {
      const m = planned.casualMemories.find(item => item.id === recalled.id);
      if (m) Object.assign(m, {status:m.kind === 'promise' ? 'asked' : m.status,
        recalledCount:m.recalledCount+1, lastRecallTurn:planned.turnIndex, lastRecalledAt:nowMs});
    }
    await saveChatLiveliness(chatKey, planned);
    if (stale()) return;
    runtime.lastInjectedPrompt = promptText;
    runtime.lastInjectionMeta = {
      ok: injectedOk,
      chars: promptText.length,
      targets: targets.map((t) => t.characterName),
      depth: 1,
      injectedAt: nowMs,
      trigger: 'intercept',
    };
    runtime.statusMessage = `已随本轮消息注入「${targets.map((t) => t.characterName).join('、')}」五层心理与活人感指令`;
    runtime.lastError = null;
    notifyListeners();
  } catch (err) {
    console.warn('[PsycheAtlas] intercept safely bypassed error:', err);
    clearInjection();
    runtime.lastError = err instanceof Error ? err.message : String(err);
    notifyListeners();
  }
}

/**
 * 回复落地后（或用户点击「扫描本段对话出场人物」时）：
 * 1. 自动从当前聊天对话识别新出场的具名人物（彻底脱离角色卡），导入当前聊天隔离空间并比对全部世界书完善五层画像；
 * 2. 评估本轮事件线索与 LOTS 证据，更新在场已录入人物的动态状态。
 */
export async function runPostTurnEvaluation(options = {}) {
  const capturedChatKey = getCurrentChatKey();
  const recentMessages = getRecentMessages(10);
  return enqueueTask(async () => {
    const settings = await ensureSettings();
    if (!settings.enabled) return { ok: false, imported: [], message: '心象引擎已暂停' };

    if (getCurrentChatKey() !== capturedChatKey) {
      return { ok: false, imported: [], message: '会话已切换，已跳过旧会话的排队任务' };
    }
    if (recentMessages.length === 0) {
      return { ok: false, imported: [], message: '当前聊天尚无对话内容可扫描' };
    }

    let allKnown = (await listAllCharacters(capturedChatKey)).filter(p=>!blocked(p));
    const early = detectPresentCharacters(recentMessages, allKnown, '', {strictCurrentScene:true});
    if (!options.scanOnly && settings.liveliness.enabled) {
      await storeMemory(capturedChatKey, memoryInput(recentMessages, early));
    }

    const lastMsg = recentMessages.at(-1);
    const turnEventId = makeTurnEventId(lastMsg);
    const duplicate = early.length && early.every(p => p.meta.lastEventId === turnEventId);
    const worldEntries = settings.autoEnrollOnChat || options.scanOnly ? allowedEntries(await loadAllActiveWorldInfoEntries()) : [];
    let joint = null;
    let jointFailure = null;
    const existing = early.filter(p => !p.manualLocks.characterLocked && p.meta.lastEventId !== turnEventId);

    // 1. 新角色自动识别导入 + 比对世界书完善五层画像（严格限定于当前对话实际出场人物）
    const newlyImportedNames = [];
    if (settings.autoEnrollOnChat || options.scanOnly) {
      /** @type {Array<{ name: string, aliases: string[], dialogueExcerpt: string }>} */
      let discovered = [];
      if ((!duplicate || options.scanOnly) && settings.api.baseUrl && settings.api.model) {
        const candidateNames = Array.from(
          new Set(
            worldEntries
              .flatMap((e) => [e.comment, ...(e.keys || [])])
              .map((s) => (typeof s === 'string' ? s.trim() : ''))
              .filter((s) => s.length >= 1 && s.length <= 16),
          ),
        );
        const discMsgs = buildNewCharacterDiscoveryPrompt(recentMessages, allKnown, candidateNames);
        const combine = !options.scanOnly && existing.length > 0;
        if (combine) {
          const evaluation = buildTurnEvaluationPrompt(existing, recentMessages);
          discMsgs[0].content = discMsgs[0].content.split('仅返回严格 JSON')[0] + '\n' +
            evaluation[0].content + '\n从 dialogue 的最后四条评估 profiles，仅从用户最新发言提取随口记忆。合并两个任务，返回同一个 JSON 对象。除 updates 和 casualMemory 外，必须同时提供 newCharacters 数组，每项为 {name, aliases, dialogueExcerpt}，没有新人物时给空数组。';
          discMsgs[1].content = JSON.stringify({ ...JSON.parse(discMsgs[1].content),
            profiles: JSON.parse(evaluation[1].content).profiles });
        }
        let discRes = await callAtlasLLM(settings, discMsgs, { maxTokens: combine ? 2700 : 800, useJsonMode:false });
        if (combine && !discRes.ok) jointFailure = discRes;
        if (combine && discRes.ok) joint = safeParseJson(discRes.content).data;
        if (combine && discRes.ok && !Array.isArray(joint?.newCharacters)) {
          discRes = await callAtlasLLM(settings, buildNewCharacterDiscoveryPrompt(recentMessages, allKnown, candidateNames),
            {maxTokens:800, useJsonMode:false});
        }
        if (discRes.ok) {
          const parsed = safeParseJson(discRes.content);
          if (parsed.ok && isPlainObject(parsed.data) && Array.isArray(parsed.data.newCharacters)) {
            discovered = parsed.data.newCharacters
              .filter((c) => isPlainObject(c) && typeof c.name === 'string')
              .map((c) => ({
                name: cleanExtractedCharacterName(c.name),
                aliases: Array.isArray(c.aliases)
                  ? c.aliases
                      .filter((a) => typeof a === 'string')
                      .map((a) => cleanExtractedCharacterName(a))
                      .filter((a) => a && !isLikelyNonPersonName(a))
                  : [],
                dialogueExcerpt: typeof c.dialogueExcerpt === 'string' ? c.dialogueExcerpt.trim() : '',
              }))
              .filter((c) => !isLikelyNonPersonName(c.name) && isCandidateEvidencedInDialogue(c, recentMessages));
          }
        }
      }

      // 始终合并 AI 识别结果与本地世界书在场扫描结果（按名字去重），彻底杜绝 AI 漏扫已出场人物
      const localDiscovered = discoverLocalNewCharacters(recentMessages, allKnown, worldEntries).filter((c) =>
        isCandidateEvidencedInDialogue(c, recentMessages),
      );
      const mergedMap = new Map();
      for (const c of [...discovered, ...localDiscovered]) {
        const k = String(c?.name || '').trim().toLowerCase();
        if (!k || mergedMap.has(k) || blocked(c)) continue;
        mergedMap.set(k, c);
      }
      discovered = Array.from(mergedMap.values());

      for (const cand of discovered.slice(0, 6)) {
        const key = normalizeCharacterKey(cand.name);
        if (await hasCharacterProfile(key, capturedChatKey)) continue;
        let prof = await getCharacterProfile(key, {
          chatKey: capturedChatKey,
          characterName: cand.name,
          characterId: key,
        });
        const matched = findWorldInfoForCharacter(cand.name, worldEntries, cand.aliases);
        const primaryLore = [
          matched.primaryLoreText,
          cand.dialogueExcerpt ? `【出场对话摘录】\n${cand.dialogueExcerpt}` : '',
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 7500);
        const relatedLore = (matched.relatedLoreText || '').slice(0, 1500);

        let payload = null;
        /** @type {'ai' | 'local'} */
        let source = 'local';
        if ((primaryLore || relatedLore) && settings.api.baseUrl && settings.api.model) {
          const splitRes = await runSplitAIBootstrap(settings, cand.name, primaryLore, relatedLore);
          if (splitRes.payload) {
            payload = splitRes.payload;
            source = 'ai';
          }
        }
        if (!payload && (primaryLore || relatedLore)) {
          payload = extractLocalFiveLayerBootstrap(cand.name, primaryLore, relatedLore);
          source = 'local';
        }
        if (payload) {
          prof = applyFiveLayerBootstrap(prof, payload, { now: Date.now(), source, lore: primaryLore, player: playerName() });
        }
        if (blocked(cand) || getCurrentChatKey() !== capturedChatKey) continue;
        await saveCharacterProfile(key, prof, capturedChatKey);
        newlyImportedNames.push(prof.characterName);
      }

      if (newlyImportedNames.length > 0) {
        allKnown = (await listAllCharacters(capturedChatKey)).filter(p=>!blocked(p));
      }
    }

    // 严格只更新当前场景（最近 2 条正文）中真正在场的人物，绝不把不在场人物的日志一起刷脏！
    if (options.scanOnly) {
      const message = newlyImportedNames.length ? '已添加 ' + newlyImportedNames.join('、') : '没有发现新的出场人物';
      notifyListeners();
      return { ok: true, imported: newlyImportedNames, message };
    }
    const present = detectPresentCharacters(recentMessages, allKnown, '', { strictCurrentScene: true });
    const report = lastMsg.role === 'assistant' ? lastMsg.content : '';
    const named = [...new Set([...allKnown.map(p=>p.characterName), ...settings.blockedNames])].filter(n=>report.includes(n));
    const ctx = getSTContext();
    const groupId = ctx?.groupId ?? ctx?.group_id;
    const solo = !present.length && !named.length && (groupId == null || groupId === '') &&
      (!lastMsg.name || /^(?:旁白|narrator|assistant)$/i.test(lastMsg.name)) ? getActiveCharacterIdentity()?.characterName : '';
    for (const p of allKnown) {
      if (!present.includes(p) && (named.includes(p.characterName) || lastMsg.name === p.characterName || solo === p.characterName) &&
          narrativeChange(report,p.characterName,named.length ? named : [p.characterName])) present.push(p);
    }
    // A named status panel can arrive without any action or dialogue. Refresh
    // that card, without inventing a new scene or requesting another AI evaluation.
    for (const p of allKnown) {
      if (present.includes(p) || blocked(p) || p.manualLocks.characterLocked ||
          !(named.includes(p.characterName) || lastMsg.name === p.characterName || solo === p.characterName)) continue;
      const bars = affectCandidates(p,{ recentMessages, hostVariables:{singleName:solo} }).filter(f => f.source === 'status_bar');
      if (!bars.length) continue;
      const hostVariables = await readHostVariables();
      const latest = await readLiveTarget(p.characterKey,capturedChatKey,p);
      if (!latest || blocked(latest) || latest.manualLocks.characterLocked) continue;
      const sync = syncLongTermAffectFromSources(latest, { hostVariables, recentMessages });
      await saveCharacterProfile(latest.characterKey,alignAffect(latest,sync),capturedChatKey);
    }
    if (present.length === 0) {
      const msg =
        newlyImportedNames.length > 0
          ? `已自动识别并比对世界书导入新人物：${newlyImportedNames.join('、')}`
          : '本段最新剧情中无已入库人物在场，未更新任何离场角色';
      runtime.statusMessage = msg;
      notifyListeners();
      return { ok: true, imported: newlyImportedNames, message: msg };
    }

    const unlockedPresent = present.filter((p) => !blocked(p) && !p.manualLocks?.characterLocked && p.meta.lastEventId !== turnEventId);
    const nowMs = Date.now();


    /** @type {Map<string, any>} */
    const aiEventMap = new Map();
    let extractedCasualMem = '';
    if (unlockedPresent.length > 0 && settings.api.baseUrl && settings.api.model) {
      const msgs = buildTurnEvaluationPrompt(unlockedPresent, recentMessages);
      const complete = Array.isArray(joint?.updates) && unlockedPresent.every(p => joint.updates.some(u =>
        [p.characterKey,p.characterName].includes(u?.characterKey || u?.characterName)));
      const llmRes = complete ? {ok:true,content:JSON.stringify(joint)}
        : jointFailure || await callAtlasLLM(settings, msgs, { maxTokens: 1800, useJsonMode: false });
      if (llmRes.ok) {
        const parsed = safeParseJson(llmRes.content);
        if (parsed.ok && isPlainObject(parsed.data) && typeof parsed.data.casualMemory === 'string') {
          extractedCasualMem = parsed.data.casualMemory.trim();
        }
        const updates =
          parsed.ok && isPlainObject(parsed.data) && Array.isArray(parsed.data.updates)
            ? parsed.data.updates
            : [];
        for (const item of updates) {
          if (!isPlainObject(item)) continue;
          const rawKey = String(item.characterKey || item.characterName || '').trim();
          const matched = unlockedPresent.find(
            (p) =>
              p.characterKey.toLowerCase() === rawKey.toLowerCase() ||
              p.characterName.toLowerCase() === rawKey.toLowerCase(),
          );
          const target = matched || (!rawKey && unlockedPresent.length === 1 ? unlockedPresent[0] : null);
          if (!target) continue;
          aiEventMap.set(target.characterKey, {
            eventId: turnEventId,
            cues: Array.isArray(item.cues) ? item.cues : [],
            adaptationDrift: isPlainObject(item.adaptationDrift) ? item.adaptationDrift : null,
            rapportDelta: isPlainObject(item.rapportDelta) ? item.rapportDelta : null,
            longTermDelta: isPlainObject(item.longTermDelta) ? item.longTermDelta : null,
            socialNetworkDelta: Array.isArray(item.socialNetworkDelta) ? item.socialNetworkDelta : [],
            summary: typeof item.summary === 'string' ? item.summary : '',
            lotsRecords: Array.isArray(item.lotsRecords) ? item.lotsRecords : [],
            innerThought: typeof item.innerThought === 'string' ? item.innerThought.trim() : '',
            nextBehavior: typeof item.nextBehavior === 'string' ? item.nextBehavior.trim() : '',
            source: 'ai',
          });
        }
      } else {
        runtime.lastError = llmRes.error;
      }
    }

    if (settings.liveliness.enabled) {
      await storeMemory(capturedChatKey, memoryInput(recentMessages, present, extractedCasualMem));
    }

    // 若开启 P2 主模型 <inner_thought> 标签模式，从最近一条助手回复里提取内心独白
    const lastAssistantMsg = recentMessages.slice().reverse().find((m) => m.role === 'assistant');
    const parsedTag =
      settings.liveliness?.innerThoughtMode === 'model_tag' && lastAssistantMsg
        ? extractInnerThoughtTag(lastAssistantMsg.content)
        : { found: false, thought: '' };

    if (getCurrentChatKey() !== capturedChatKey) return staleTarget();
    const hostVariables = await readHostVariables();
    if (getCurrentChatKey() !== capturedChatKey) return staleTarget();
    const names = [];
    for (let pIdx = 0; pIdx < present.length; pIdx += 1) {
      // A long-running analysis may finish after a user edit or a world book refresh.
      const original = present[pIdx];
      let prof = await readLiveTarget(original.characterKey, capturedChatKey, original);
      if (!prof || blocked(prof)) continue;
      present[pIdx] = prof;
      if (prof.manualLocks?.characterLocked) {
        names.push(prof.characterName + '(手动锁定)');
        continue;
      }
      // 回复落地后优先同步角色卡变量/最新状态栏中的长期属性，确保已同步字段不被重复加减
      const preSync = syncLongTermAffectFromSources(prof, {
        hostVariables,
        recentMessages,
        nowMs,
      });
      prof = alignAffect(prof, preSync);
      let ev = aiEventMap.get(prof.characterKey);
      if (!ev) {
        const local = estimateLocalTurnEvent(prof, recentMessages);
        ev = { ...local, eventId: turnEventId, source: 'local' };
      }

      const stepRes = stepPsycheTurn(prof, ev, { now: nowMs, source: ev.source });
      if (stepRes.skippedDuplicate) {
        await saveCharacterProfile(prof.characterKey, prof, capturedChatKey);
        names.push(prof.characterName);
        continue;
      }
      const nextProf = stepRes.profile;
      const delta = narrativeChange(report, prof.characterName, named.length ? named : present.map(p=>p.characterName), present[pIdx].longTermAffect.affection);
      applyStoryChange(nextProf, present[pIdx], delta, turnEventId);
      if (Array.isArray(ev.socialNetworkDelta) && ev.socialNetworkDelta.length > 0) {
        nextProf.layer5_ecology5p = {
          ...nextProf.layer5_ecology5p,
          socialNetwork: mergeSocialNetworkUpdates(
            nextProf.layer5_ecology5p?.socialNetwork || [],
            ev.socialNetworkDelta,
            { now: nowMs, source: 'chat', selfName: nextProf.characterName },
          ),
        };
      }
      if (!prof.liveProjection?.manualOverride) {
        const synth = synthesizeLiveProjection(nextProf, { lastStepReport: stepRes });
        const tagThought = pIdx === 0 && parsedTag.found ? parsedTag.thought : '';
        nextProf.liveProjection = {
          innerThought: tagThought || ev.innerThought || synth.innerThought,
          nextBehavior: ev.nextBehavior || synth.nextBehavior,
          updatedAt: nowMs,
          source: tagThought || ev.innerThought || ev.nextBehavior ? 'ai' : 'local',
          manualOverride: false,
        };
      }
      const saved = await saveCharacterProfile(prof.characterKey, nextProf, capturedChatKey);
      syncLiveInjectionIfActive(saved);
      names.push(saved.characterName);
    }

    const importNote = newlyImportedNames.length > 0 ? `新导入「${newlyImportedNames.join('、')}」并比对世界书；` : '';
    const msg = `${importNote}已更新本轮五层心理演化（${names.join('、')}）`;
    runtime.statusMessage = msg;
    notifyListeners();
    return { ok: true, imported: newlyImportedNames, message: msg };
  });
}

/* ============================================================================
 * 手动精细编辑、单路径锁定与整角色纯手动控场控制接口
 * ============================================================================ */

export async function updateCharacterFromUI(characterKey, mutator, options = {}) {
  const chatKey = options?.chatKey || getCurrentChatKey();
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await ensureSettings();
    const current = await getCharacterProfile(key, { chatKey });
    const draft = normalizeCharacterProfile(current, { chatKey });
    const res = await mutator(draft);
    const target = normalizeCharacterProfile(isPlainObject(res) ? res : draft, { chatKey });
    target.lots.discrepancies = recomputeLotsDiscrepancies(target.lots.records);
    if (options.refreshProjection === true) {
      const synth = synthesizeLiveProjection(target);
      target.liveProjection = {
        innerThought: synth.innerThought,
        nextBehavior: synth.nextBehavior,
        updatedAt: Date.now(),
        source: 'local',
        manualOverride: false,
      };
    }
    target.meta.updatedAt = Date.now();
    const saved = await saveCharacterProfile(key, target, chatKey);
    syncLiveInjectionIfActive(saved);
    if (typeof options.statusMessage === 'string' && options.statusMessage.trim()) {
      runtime.statusMessage = options.statusMessage.trim();
    }
    notifyListeners();
    return saved;
  });
}

/**
 * 确定并永久锁定「不可更改的性格底色」（此后 AI 与世界书重读均不可再修改此栏目；用户仍可手动编辑）。
 */
export async function confirmImmutableCore(characterKey, summaryText) {
  return updateCharacterFromUI(characterKey, (draft) => {
    draft.immutableCore = {
      summary: typeof summaryText === 'string' ? summaryText.trim().slice(0, 1200) : draft.immutableCore.summary,
      locked: true,
      lockedAt: Date.now(),
    };
    runtime.statusMessage = `🔒 已确定「${draft.characterName}」的性格底色（此后 AI 不可再修改）`;
    return draft;
  });
}

export async function toggleCharacterManualLock(characterKey, forceLocked) {
  return updateCharacterFromUI(characterKey, (draft) => {
    const next =
      typeof forceLocked === 'boolean' ? forceLocked : !draft.manualLocks.characterLocked;
    draft.manualLocks.characterLocked = next;
    runtime.statusMessage = next
      ? `🔒 已开启「${draft.characterName}」纯手动控场锁定（AI 不再自动改动其数值）`
      : `🤖 已恢复「${draft.characterName}」AI 协同演化模式（仍可随时手调）`;
    return draft;
  });
}

export async function togglePathLock(characterKey, path, forceLocked) {
  const cleanPath = typeof path === 'string' ? path.trim() : '';
  if (!cleanPath) return null;
  return updateCharacterFromUI(characterKey, (draft) => {
    const list = [...(draft.manualLocks.lockedPaths || [])];
    const has = list.includes(cleanPath);
    const shouldLock = typeof forceLocked === 'boolean' ? forceLocked : !has;
    if (shouldLock && !has) list.push(cleanPath);
    if (!shouldLock && has) list.splice(list.indexOf(cleanPath), 1);
    draft.manualLocks.lockedPaths = list;
    runtime.statusMessage = shouldLock ? `🔒 已锁定字段 ${cleanPath}` : `🔓 已解锁字段 ${cleanPath}`;
    return draft;
  });
}

export async function unlockAllLocks(characterKey) {
  return updateCharacterFromUI(characterKey, (draft) => {
    draft.manualLocks = { characterLocked: false, lockedPaths: [] };
    runtime.statusMessage = `🔓 已解除「${draft.characterName}」全部手动锁定`;
    return draft;
  });
}

export async function resynthesizeLiveProjection(characterKey, chatKeyOverride = null) {
  const chatKey = chatKeyOverride || getCurrentChatKey();
  const key = normalizeCharacterKey(characterKey || runtime.activeCharacterKey || '');
  if (!key || key === 'default_character') {
    return { ok: false, source: 'local', profile: null, message: '未选中有效人物' };
  }
  const settings = await ensureSettings();
  const current = await readLiveTarget(key, chatKey);
  if (!current) return staleTarget();
  const recentMessages = getRecentMessages(4);
  const nowMs = Date.now();
  let innerThought = '';
  let nextBehavior = '';
  /** @type {'ai' | 'local'} */
  let source = 'local';
  let aiError = '';

  if (settings.api.baseUrl && settings.api.model) {
    const msgs = buildLiveProjectionPrompt(current, recentMessages);
    const res = await callAtlasLLM(settings, msgs, {
      timeoutMs: settings.api.timeoutMs,
      maxTokens: 600,
      useJsonMode: false,
    });
    if (res.ok) {
      const parsed = safeParseJson(res.content);
      if (parsed.ok && isPlainObject(parsed.data)) {
        innerThought = typeof parsed.data.innerThought === 'string' ? parsed.data.innerThought.trim() : '';
        nextBehavior = typeof parsed.data.nextBehavior === 'string' ? parsed.data.nextBehavior.trim() : '';
        if (innerThought || nextBehavior) source = 'ai';
      } else {
        aiError = parsed.error || 'JSON解析失败';
      }
    } else {
      aiError = res.error || '接口调用失败';
    }
  }

  // 重新读取最新档案，只覆盖 liveProjection，绝不撤销等待期间的性格底色锁或其他手动编辑
  const latest = await readLiveTarget(key, chatKey, current);
  if (!latest) return staleTarget();
  if (latest.liveProjection.updatedAt !== current.liveProjection.updatedAt ||
      latest.liveProjection.innerThought !== current.liveProjection.innerThought ||
      latest.liveProjection.nextBehavior !== current.liveProjection.nextBehavior) {
    return { ok: false, skipped: true, message: '心声已更新，已保留最新内容', profile: latest };
  }
  const fallback = synthesizeLiveProjection(latest);
  const nextProf = normalizeCharacterProfile(
    {
      ...latest,
      liveProjection: {
        innerThought: (innerThought || fallback.innerThought).slice(0, 320),
        nextBehavior: (nextBehavior || fallback.nextBehavior).slice(0, 320),
        updatedAt: nowMs,
        source,
        manualOverride: false,
      },
      meta: { ...latest.meta, updatedAt: Math.max(latest.meta.updatedAt, nowMs) },
    },
    { chatKey, now: nowMs },
  );
  const saved = await saveCharacterProfile(key, nextProf, chatKey);
  syncLiveInjectionIfActive(saved);
  const msg =
    source === 'ai'
      ? `✅ AI已结合最新剧情与当前数值重新推演「${saved.characterName}」的内心想法与行动`
      : aiError
        ? `已按本地数值重新推演（AI推演失败：${aiError}）`
        : `已按当前五层数值重新推演「${saved.characterName}」的内心想法与行动`;
  runtime.statusMessage = msg;
  notifyListeners();
  return { ok: true, source, profile: saved, message: msg };
}

export async function applyManualInjectionNow(characterKey) {
  const chatKey = getCurrentChatKey();
  await runtime.flushEditor?.();
  if (getCurrentChatKey() !== chatKey) return '';
  const settings = await ensureSettings();
  const key = normalizeCharacterKey(characterKey || runtime.activeCharacterKey || '');
  if (!key || key === 'default_character') return '';
  if (!settings.enabled || !await hasCharacterProfile(key, chatKey)) return '';
  const prof = (await syncCardAffect(key)).profile;
  if (!prof || !runtime.settings.enabled) return '';
  runtime.currentChatKey = chatKey;
  runtime.activeBlocks = null;
  runtime.activeCharacterKey = prof.characterKey;
  runtime.activeProfile = prof;
  const promptText = settings.enabled
    ? buildDirectorPrompt(prof, { maxChars: settings.maxPromptChars })
    : '';
  const injectedOk = injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
  runtime.lastInjectionMeta = {
    ok: injectedOk,
    chars: promptText.length,
    targets: [prof.characterName],
    depth: 1,
    injectedAt: Date.now(),
    trigger: 'manual',
  };
  runtime.statusMessage = `⚡ 已将「${prof.characterName}」当前五层画像写入下一轮提示词`;
  notifyListeners();
  return promptText;
}

// A read or a policy change is not a story turn. It never calls the generation API.
export function syncCardAffect(characterKey, change = null) {
  const chatKey = getCurrentChatKey();
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    if (chatKey !== getCurrentChatKey()) return staleTarget();
    const hostVariables = await readHostVariables();
    const profile = await readLiveTarget(key, chatKey);
    if (!profile) return staleTarget();
    const candidates = affectCandidates(profile, { hostVariables, recentMessages: getRecentMessages(8) });
    const lt = profile.longTermAffect;
    if (change) {
      const { axis, policy, binding, scaleMin, scaleMax } = change;
      if (!LONG_TERM_AFFECT_KEYS.includes(axis) || !['manual','auto','local','bound'].includes(policy))
        throw Error('请选择有效的属性与来源');
      if (policy === 'bound' && !candidates.some(c => c.id === binding)) throw Error('字段已变化，请重新读取');
      if (policy === 'bound' && !(Number.isFinite(scaleMin) && Number.isFinite(scaleMax) && scaleMax > scaleMin))
        throw Error('最大值必须大于最小值');
      const meta = lt.syncMeta[axis];
      if (policy !== 'manual') {
        meta.binding = policy === 'bound' ? binding : '';
        meta.scaleMin = policy === 'bound' ? scaleMin : null;
        meta.scaleMax = policy === 'bound' ? scaleMax : null;
        meta.lastSyncedAt = null;
        meta.sourcePath = meta.sourceKey = meta.sourceChannel = '';
      }
      meta.storyDelta = 0;
      meta.storyBase = null;
      meta.policy = policy;
      meta.mode = policy === 'manual' ? 'manual' : 'autonomous';
    }
    const locked = profile.manualLocks.characterLocked;
    const sync = syncLongTermAffectFromSources(profile, { candidates });
    const next = alignAffect(profile, sync);
    const saved = !change && (locked || JSON.stringify(lt) === JSON.stringify(next.longTermAffect))
      ? profile : await saveCharacterProfile(key, next, chatKey);
    if (getCurrentChatKey() !== chatKey) return staleTarget();
    if (saved !== profile) { syncLiveInjectionIfActive(saved); notifyListeners(); }
    return { ok: true, profile: saved, candidates, tickets: templateTickets(saved,candidates,hostVariables.singleName), count: sync.syncedCoreKeys.length, locked };
  });
}

export function writeTemplateField(characterKey, expected, value, confirmChange) {
  const chatKey = getCurrentChatKey();
  return enqueueTask(async () => {
    const hostVariables = await readHostVariables();
    const profile = await readLiveTarget(characterKey,chatKey);
    if (!profile) return staleTarget();
    const candidates = affectCandidates(profile,{hostVariables,recentMessages:getRecentMessages(8)});
    const fresh = alignAffect(profile,syncLongTermAffectFromSources(profile,{candidates}));
    return commitTemplate(fresh,templateTickets(fresh,candidates,hostVariables.singleName),expected,value,confirmChange);
  });
}

export function writeCardAffect(characterKey, axis, expected, confirmChange) {
  const chatKey = getCurrentChatKey();
  return enqueueTask(async () => {
    const hostVariables = await readHostVariables();
    const profile = await readLiveTarget(characterKey, chatKey);
    if (!profile || !LONG_TERM_AFFECT_KEYS.includes(axis)) return staleTarget();
    const lt = profile.longTermAffect;
    const meta = lt.syncMeta[axis];
    const candidates = affectCandidates(profile, { hostVariables, recentMessages: getRecentMessages(8) });
    const item = candidates.find(c => c.id === expected.id && c.writable);
    if (!item || meta.policy !== 'manual' || meta.sourcePath !== item.sourcePath ||
        expected.original !== item.original || expected.raw !== item.raw || item.swipe !== expected.swipe || item.options.message_id !== expected.options?.message_id ||
        expected.min !== item.min || expected.max !== item.max || (meta.binding && meta.binding !== item.id))
      throw Error('来源已变化或不可写，请重新读取');
    const min = meta.scaleMin ?? item.min;
    const max = meta.scaleMax ?? item.max;
    const value = Number((min + lt[axis] * (max - min) / 100).toFixed(6));
    const label = item.sourcePath + (item.options.type === 'message' ? '（消息索引 ' + item.options.message_id + '）' : '');
    if (!confirmChange || confirmChange(label + '\n' + item.raw + ' → ' + value + '\n仅写回这个数字。成功后可切回跟随卡值。') !== true)
      return { ok: false, message: '已取消' };
    await writeHostNumber(chatKey, item, value);
    return { ok: true, message: '已写回并核对卡值，当前仍为手动优先' };
  });
}

export async function updateSettings(nextSettings) {
  const saved = await saveSettings(nextSettings);
  runtime.settings = saved;
  runtime.settingsLoaded = true;
  syncCoexistenceFlags(saved.enabled);
  if (!saved.enabled || runtime.lastInjectionMeta?.targets?.some(n=>blocked(n,saved))) clearInjection();
  runtime.statusMessage = 'PsycheAtlas 配置已保存并生效';
  notifyListeners();
  return saved;
}

export async function indexApiModels() {
  return fetchAvailableModels(await ensureSettings());
}

export async function probeApiConnection() {
  return testAtlasApiConnection(await ensureSettings());
}

export async function inspectWorldInfo(options = {}) {
  return inspectSTWorldInfo(options);
}

/**
 * 一键清理当前聊天中历史误识别的非人名条目（如职位、亲属泛称、系统术语、器物组合）。
 */
export async function purgeNonPersonProfiles() {
  const chatKey = getCurrentChatKey();
  return enqueueTask(async () => {
    const all = await listAllCharacters(chatKey);
    const removed = [];
    for (const c of all) {
      if (!isValidPersonalName(c.characterName)) {
        await deleteCharacterStorage(c.characterKey, chatKey);
        removed.push(c.characterName);
        if (runtime.currentChatKey === chatKey && (runtime.activeCharacterKey === c.characterKey || runtime.activeBlocks?.has(c.characterKey))) {
          clearInjection();
        }
      }
    }
    const msg =
      removed.length > 0
        ? `已清理 ${removed.length} 条非人名记录：${removed.join('、')}`
        : '当前名录全部为有效人物姓名，无需清理';
    runtime.statusMessage = msg;
    notifyListeners();
    return { ok: true, removed, message: msg };
  });
}

export const psycheAtlasController = Object.freeze({
  getRuntimeSnapshot,
  subscribe,
  syncCurrentChat,
  ensureCharacterProfile,
  deleteCharacterProfile,
  purgeNonPersonProfiles,
  bootstrapCharacter,
  compileChatWorldPrimitives,
  compileCharacterPrimitives,
  runPostTurnEvaluation,
  updateCharacterFromUI,
  confirmImmutableCore,
  toggleCharacterManualLock,
  togglePathLock,
  unlockAllLocks,
  resynthesizeLiveProjection,
  applyManualInjectionNow,
  syncCardAffect,
  writeCardAffect,
  writeTemplateField,
  setEditorFlush(fn) { runtime.flushEditor = fn; },
  updateSettings,
  indexApiModels,
  probeApiConnection,
  inspectWorldInfo,
  resetFloatingOrbPosition: () => resetFloatingOrbPosition(),
  openPhone: async () => {
    if (typeof document !== 'undefined') {
      mountFloatingModal(psycheAtlasController);
    }
    await forceOpenAndResetModal();
  },
  getAllCharacters: () => listAllCharacters(getCurrentChatKey()),
  async setNameBlocked(name, active) {
    const clean = String(name).trim().slice(0,140);
    if (!clean || !blockKey(clean)) throw Error('请输入有效名称');
    const settings = normalizeSettings(await ensureSettings());
    settings.blockedNames = settings.blockedNames.filter(n => blockKey(n) !== blockKey(clean));
    if (active) settings.blockedNames.push(clean);
    return updateSettings(settings);
  },
  getChatLiveliness: () => getChatLiveliness(getCurrentChatKey()),
  async setPromiseStatus(id, status) {
    const chatKey = getCurrentChatKey();
    const live = await getChatLiveliness(chatKey);
    const m = live.casualMemories.find(x=>x.id===id && x.kind==='promise');
    if (m && ['open','done','cancelled'].includes(status)) {
      m.status = status;
      if (status === 'open') m.lastRecallTurn = null;
      await saveChatLiveliness(chatKey,live);
      notifyListeners();
    }
  },
  deleteCasualMemory: async (memId) => {
    const ck = getCurrentChatKey();
    const cur = await getChatLiveliness(ck);
    const next = { ...cur, casualMemories: cur.casualMemories.filter((m) => m.id !== memId) };
    await saveChatLiveliness(ck, next);
    notifyListeners();
    return next;
  },
  exportBackupJson: () => exportAllBackup(),
  importBackupJson: async (txt) => {
    const r = await importAllBackup(txt);
    if (r.ok) {
      runtime.settings = await getSettings();
      syncCoexistenceFlags(runtime.settings.enabled);
      clearInjection();
      await syncCurrentChat();
      notifyListeners();
    }
    return r;
  },
});

if (typeof globalThis !== 'undefined') {
  globalThis.psycheAtlasIntercept = psycheAtlasIntercept;
}

export async function ensureAtlasUiMounted() {
  if (typeof document === 'undefined') return false;
  let modalOk = false;
  let drawerOk = false;
  try {
    modalOk = Boolean(mountFloatingModal(psycheAtlasController));
  } catch (err) {
    console.warn('[PsycheAtlas] modal mount warning:', err);
  }
  try {
    drawerOk = Boolean(mountSettingsDrawer(psycheAtlasController));
  } catch (err) {
    console.warn('[PsycheAtlas] drawer mount warning:', err);
  }
  return modalOk && drawerOk;
}

export function resetAtlasRuntimeForTests() {
  if (runtime.unbindEvents) {
    runtime.unbindEvents();
    runtime.unbindEvents = null;
  }
  if (runtime.stopDomWatcher) {
    runtime.stopDomWatcher();
    runtime.stopDomWatcher = null;
  }
  clearTimeout(runtime.cardTimer);
  runtime.initialized = false;
  runtime.flushEditor = null;
  runtime.settingsLoaded = false;
  runtime.settings = createDefaultSettings();
  runtime.currentChatKey = 'default_chat';
  runtime.activeCharacterKey = null;
  runtime.activeProfile = null;
  runtime.lastInjectedPrompt = '';
  runtime.lastInjectionMeta = null;
  runtime.activeBlocks = null;
  runtime.lastLivelinessTrace = null;
  runtime.lastError = null;
  runtime.statusMessage = 'PsycheAtlas 心象图谱已就绪（按当前聊天自动隔离，初始名录为空）';
  runtime.listeners.clear();
  runtime.serialQueue = Promise.resolve();
  clearMemoryBackend();
}

export async function initPsycheAtlas() {
  if (runtime.initialized) {
    await ensureAtlasUiMounted();
    return;
  }
  runtime.initialized = true;

  // 先挂载 UI（绝不因 IndexedDB 慢或卡住导致界面消失）
  if (typeof document !== 'undefined') {
    const ok = await ensureAtlasUiMounted();
    if (!ok && !runtime.stopDomWatcher) {
      const timer = setInterval(() => {
        ensureAtlasUiMounted().then((done) => {
          if (done && getSTExtensionContainer() && runtime.stopDomWatcher) {
            runtime.stopDomWatcher();
          }
        });
      }, 450);
      const stop = () => {
        clearInterval(timer);
        runtime.stopDomWatcher = null;
      };
      runtime.stopDomWatcher = stop;
      setTimeout(stop, 20000);
    }
  }

  await ensureSettings();
  // MVU can finish after MESSAGE_RECEIVED. Re-read the actual active branch, never
  // trust an event payload from a different chat or count the event as a turn.
  function scheduleCardRefresh(delay = 100) {
    clearTimeout(runtime.cardTimer);
    const chatKey = getCurrentChatKey();
    runtime.cardTimer = setTimeout(async () => {
      if (!runtime.settings.enabled || chatKey !== getCurrentChatKey()) return;
      try {
        const known = await listAllCharacters(chatKey);
        const targets = detectPresentCharacters(getRecentMessages(4), known, '', { strictCurrentScene: true });
        for (const p of targets) {
          if (chatKey !== getCurrentChatKey()) break;
          if (!blocked(p) && !p.manualLocks.characterLocked) await syncCardAffect(p.characterKey);
        }
      } catch (err) { console.warn('[PsycheAtlas] card refresh failed', err); }
    }, delay);
  }
  runtime.unbindEvents = bindSTEvents({
    onCardUpdated: () => scheduleCardRefresh(),
    onAppReady: () => {
      ensureAtlasUiMounted().catch(() => {});
      syncCurrentChat().catch(() => {});
    },
    onChatChanged: () => syncCurrentChat(),
    onMessageReceived: () => {
      if (globalThis.TavernHelper || globalThis.Mvu || !runtime.settings.autoEvaluateOnMessage) scheduleCardRefresh(1200);
      if (runtime.settings.autoEvaluateOnMessage) {
        runPostTurnEvaluation().catch(() => {});
      }
    },
  });

  await syncCurrentChat();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const start = () => initPsycheAtlas().catch((e) => console.warn('[PsycheAtlas] init error:', e));
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
