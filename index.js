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
  isPlainObject,
  normalizeCharacterKey,
  normalizeCharacterProfile,
  normalizeSettings,
} from './core/schema.js';
import { stepPsycheTurn } from './core/adaptationEngine.js';
import { recomputeLotsDiscrepancies } from './core/narrativeLots.js';
import { buildDirectorPrompt } from './core/directorBuilder.js';
import {
  applyFiveLayerBootstrap,
  buildFiveLayerBootstrapPrompt,
  buildTurnEvaluationPrompt,
  detectPresentCharacters,
  estimateLocalTurnEvent,
  extractLocalFiveLayerBootstrap,
  safeParseJson,
} from './core/aiExtractor.js';
import {
  clearMemoryBackend,
  deleteCharacterProfile as deleteCharacterStorage,
  exportAllBackup,
  getCharacterProfile,
  getSettings,
  hasCharacterProfile,
  importAllBackup,
  listAllCharacters,
  saveCharacterProfile,
  saveSettings,
} from './adapters/storageIdb.js';
import {
  callAtlasLLM,
  fetchAvailableModels,
  testAtlasApiConnection,
} from './adapters/apiClient.js';
import {
  bindSTEvents,
  getActiveCharacterIdentity,
  getRecentMessages,
  getSTExtensionContainer,
  injectDirectorPrompt,
  listAvailableSTCharacters,
  readCharacterLoreText,
} from './adapters/stBridge.js';

const UI_VERSION = '1.1.0';

const runtime = {
  initialized: false,
  settingsLoaded: false,
  settings: createDefaultSettings(),
  activeCharacterKey: null,
  activeProfile: null,
  lastInjectedPrompt: '',
  statusMessage: 'PsycheAtlas 心象图谱已就绪（初始角色名录为空）',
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
  return {
    initialized: runtime.initialized,
    settings: normalizeSettings(runtime.settings),
    activeCharacterKey: runtime.activeCharacterKey,
    activeProfile: runtime.activeProfile ? normalizeCharacterProfile(runtime.activeProfile) : null,
    detectedIdentity: getActiveCharacterIdentity(),
    lastInjectedPrompt: runtime.lastInjectedPrompt,
    statusMessage: runtime.statusMessage,
    lastError: runtime.lastError,
  };
}

export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  runtime.listeners.add(listener);
  return () => runtime.listeners.delete(listener);
}

function syncLiveInjectionIfActive(savedProfile) {
  if (!savedProfile || runtime.activeCharacterKey !== savedProfile.characterKey) return;
  runtime.activeProfile = savedProfile;
  if (!runtime.settings.enabled) {
    injectDirectorPrompt('', 1);
    return;
  }
  const recent = getRecentMessages(4);
  const recentText = recent.map((m) => m.content).join('\n');
  const promptText = buildDirectorPrompt(savedProfile, {
    maxChars: runtime.settings.maxPromptChars,
    recentText,
  });
  injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
}

/**
 * 从酒馆角色卡与关联世界书为指定角色构建五层现代心理学画像。
 * @param {string | null} [characterKeyOverride]
 * @param {boolean} [force=false]
 */
export async function bootstrapCharacter(characterKeyOverride = null, force = false) {
  const identity = getActiveCharacterIdentity();
  const targetKey = normalizeCharacterKey(
    characterKeyOverride || runtime.activeCharacterKey || identity?.characterKey || '',
  );
  if (!targetKey || targetKey === 'default_character') {
    return { ok: false, message: '未选中有效角色，无法提取五层画像', profile: null };
  }

  return enqueueTask(async () => {
    const settings = await ensureSettings();
    const profile = await getCharacterProfile(targetKey, {
      characterName: identity?.characterKey === targetKey ? identity?.characterName : undefined,
      characterId: identity?.characterKey === targetKey ? identity?.characterId : undefined,
    });

    if (!force && profile.meta.bootstrappedAt !== null) {
      return { ok: true, skipped: true, message: '该角色已完成五层心理建档', profile };
    }

    const lore = await readCharacterLoreText({ characterKey: targetKey });
    if (!lore || !lore.rawText) {
      const savedPlain = await saveCharacterProfile(targetKey, profile);
      syncLiveInjectionIfActive(savedPlain);
      notifyListeners();
      return { ok: false, message: '未检测到可提取的角色卡或世界书文本（已保留默认档案，可手动编辑）', profile: savedPlain };
    }

    const nowMs = Date.now();
    let payload = null;
    /** @type {'ai' | 'local'} */
    let source = 'local';

    if (settings.api.baseUrl && settings.api.model) {
      const msgs = buildFiveLayerBootstrapPrompt(lore.characterName || profile.characterName, lore.rawText);
      const llmRes = await callAtlasLLM(settings, msgs, { timeoutMs: 26000, maxTokens: 1600 });
      if (llmRes.ok) {
        const parsed = safeParseJson(llmRes.content);
        if (parsed.ok && isPlainObject(parsed.data)) {
          payload = parsed.data;
          source = 'ai';
        }
      }
    }

    if (!payload) {
      payload = extractLocalFiveLayerBootstrap(lore.characterName || profile.characterName, lore.rawText);
      source = 'local';
    }

    const merged = applyFiveLayerBootstrap(profile, payload, { now: nowMs, source });
    const saved = await saveCharacterProfile(targetKey, merged);
    syncLiveInjectionIfActive(saved);
    runtime.lastError = null;
    runtime.statusMessage = `已为「${saved.characterName}」完成五层心理学建档（${source === 'ai' ? 'AI深度抽取' : '本地规则提取'}）`;
    notifyListeners();
    return { ok: true, source, message: runtime.statusMessage, profile: saved };
  });
}

/**
 * 同步当前酒馆角色：默认仅加载已录入角色，绝不在初始页面擅自预建角色。
 * @param {{ enrollIfMissing?: boolean }} [options={}]
 */
export async function syncActiveCharacter(options = {}) {
  try {
    const enrollIfMissing = options?.enrollIfMissing === true;
    const settings = await ensureSettings();
    const identity = getActiveCharacterIdentity();
    if (!identity) {
      runtime.activeCharacterKey = null;
      runtime.activeProfile = null;
      injectDirectorPrompt('', 1);
      notifyListeners();
      return null;
    }

    const existed = await hasCharacterProfile(identity.characterKey);
    if (!existed && !enrollIfMissing) {
      runtime.activeCharacterKey = null;
      runtime.activeProfile = null;
      injectDirectorPrompt('', 1);
      notifyListeners();
      return null;
    }

    let profile = await getCharacterProfile(identity.characterKey, {
      characterName: identity.characterName,
      characterId: identity.characterId,
    });
    if (!existed) {
      profile = await saveCharacterProfile(identity.characterKey, profile);
    }

    runtime.activeCharacterKey = identity.characterKey;
    runtime.activeProfile = profile;
    notifyListeners();

    if (!existed && settings.enabled && settings.autoEnrollOnChat && profile.meta.bootstrappedAt === null) {
      bootstrapCharacter(identity.characterKey, false).catch(() => {});
    }
    return profile;
  } catch (err) {
    console.warn('[PsycheAtlas] syncActiveCharacter error:', err);
    return null;
  }
}

/**
 * 一键录入当前正在聊天的角色，并可选立即从角色卡/世界书抽取五层画像。
 */
export async function enrollCurrentCharacter(options = {}) {
  const readWorldInfo = options?.readWorldInfo !== false;
  const identity = getActiveCharacterIdentity();
  if (!identity) {
    return { ok: false, message: '当前未打开酒馆角色聊天，请手动输入角色名录入', profile: null };
  }
  const profile = await syncActiveCharacter({ enrollIfMissing: true });
  if (!profile) return { ok: false, message: '录入失败', profile: null };
  if (readWorldInfo) {
    const res = await bootstrapCharacter(identity.characterKey, true);
    if (res.profile) return { ok: true, message: res.message, profile: res.profile };
  }
  runtime.statusMessage = `已录入角色「${profile.characterName}」，点击角色卡片即可查看五层心理画像`;
  notifyListeners();
  return { ok: true, message: runtime.statusMessage, profile };
}

/**
 * 手动录入任意新角色档案。
 */
export async function ensureCharacterProfile(characterKeyOrName, displayName = '', options = {}) {
  const key = normalizeCharacterKey(characterKeyOrName || displayName);
  const profile = await getCharacterProfile(key, {
    characterName: displayName || key,
    characterId: key,
  });
  let saved = await saveCharacterProfile(key, profile);
  const identity = getActiveCharacterIdentity();
  if (identity && identity.characterKey === saved.characterKey) {
    runtime.activeCharacterKey = saved.characterKey;
    runtime.activeProfile = saved;
  }
  if (options?.readWorldInfo === true) {
    const boot = await bootstrapCharacter(saved.characterKey, true);
    if (boot.profile) saved = boot.profile;
  } else {
    runtime.statusMessage = `已录入角色「${saved.characterName}」，点击角色卡片即可查看五层属性`;
    notifyListeners();
  }
  return saved;
}

/**
 * 从名录中删除指定角色。
 */
export async function deleteCharacterProfile(characterKey) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await deleteCharacterStorage(key);
    if (runtime.activeCharacterKey === key) {
      runtime.activeCharacterKey = null;
      runtime.activeProfile = null;
      injectDirectorPrompt('', 1);
    }
    runtime.statusMessage = '已移除该角色档案';
    notifyListeners();
    return true;
  });
}

/**
 * SillyTavern 生成前同步拦截器（0ms 本地编译五层导演提示词，绝不阻塞生成）。
 */
export async function psycheAtlasIntercept(chat, contextSize, abort, type) {
  void contextSize;
  void abort;
  try {
    if (type === 'quiet') return;
    const settings = await ensureSettings();
    syncCoexistenceFlags(settings.enabled);
    const identity = getActiveCharacterIdentity();

    if (!settings.enabled || !identity) {
      injectDirectorPrompt('', 1);
      return;
    }

    const existed = await hasCharacterProfile(identity.characterKey);
    if (!existed && !settings.autoEnrollOnChat) {
      injectDirectorPrompt('', 1);
      return;
    }

    let profile = await getCharacterProfile(identity.characterKey, {
      characterName: identity.characterName,
      characterId: identity.characterId,
    });
    if (!existed) {
      const lore = await readCharacterLoreText({ characterKey: identity.characterKey });
      if (lore && lore.rawText) {
        const localPayload = extractLocalFiveLayerBootstrap(
          lore.characterName || profile.characterName,
          lore.rawText,
        );
        profile = applyFiveLayerBootstrap(profile, localPayload, { now: Date.now(), source: 'local' });
      }
      profile = await saveCharacterProfile(identity.characterKey, profile);
      if (settings.api.baseUrl && settings.api.model) {
        bootstrapCharacter(identity.characterKey, true).catch(() => {});
      }
    }

    runtime.activeCharacterKey = identity.characterKey;
    runtime.activeProfile = profile;

    const recentMsgs = Array.isArray(chat) && chat.length > 0 ? chat.slice(-4) : getRecentMessages(4);
    const recentText = recentMsgs
      .map((m) => (typeof m?.mes === 'string' ? m.mes : typeof m?.content === 'string' ? m.content : ''))
      .filter(Boolean)
      .join('\n');

    const promptText = buildDirectorPrompt(profile, {
      maxChars: settings.maxPromptChars,
      recentText,
    });
    injectDirectorPrompt(promptText, 1);
    runtime.lastInjectedPrompt = promptText;
    runtime.statusMessage = `已为「${profile.characterName}」注入五层心理导演指令（${promptText.length} 字）`;
    runtime.lastError = null;
    notifyListeners();
  } catch (err) {
    console.warn('[PsycheAtlas] intercept safely bypassed error:', err);
    runtime.lastError = err instanceof Error ? err.message : String(err);
    notifyListeners();
  }
}

/**
 * 回复落地后：后台静默评估最新一轮对话对在场已录入角色的事件线索、五层动态状态与 LOTS 证据。
 */
export async function runPostTurnEvaluation() {
  return enqueueTask(async () => {
    const settings = await ensureSettings();
    if (!settings.enabled) return;

    const identity = getActiveCharacterIdentity();
    const recentMessages = getRecentMessages(6);
    if (recentMessages.length === 0) return;

    let newlyEnrolledKey = null;
    if (identity) {
      const existed = await hasCharacterProfile(identity.characterKey);
      if (!existed && settings.autoEnrollOnChat) {
        const init = await getCharacterProfile(identity.characterKey, {
          characterName: identity.characterName,
          characterId: identity.characterId,
        });
        await saveCharacterProfile(identity.characterKey, init);
        newlyEnrolledKey = identity.characterKey;
      }
    }

    const allKnown = await listAllCharacters();
    const present = detectPresentCharacters(
      recentMessages,
      allKnown,
      identity?.characterKey || runtime.activeCharacterKey || '',
    );
    if (present.length === 0) return;

    const unlockedPresent = present.filter((p) => !p.manualLocks?.characterLocked);
    const nowMs = Date.now();
    const lastMsg = recentMessages[recentMessages.length - 1];
    const turnEventId = `evt_${recentMessages.length}_${String(lastMsg?.content || '').slice(0, 24)}`;

    /** @type {Map<string, any>} */
    const aiEventMap = new Map();
    if (unlockedPresent.length > 0 && settings.api.baseUrl && settings.api.model) {
      const msgs = buildTurnEvaluationPrompt(unlockedPresent, recentMessages);
      const llmRes = await callAtlasLLM(settings, msgs, { maxTokens: 1200 });
      if (llmRes.ok) {
        const parsed = safeParseJson(llmRes.content);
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
          const target = matched || (unlockedPresent.length === 1 ? unlockedPresent[0] : null);
          if (!target) continue;
          aiEventMap.set(target.characterKey, {
            eventId: turnEventId,
            cues: Array.isArray(item.cues) ? item.cues : [],
            summary: typeof item.summary === 'string' ? item.summary : '',
            lotsRecords: Array.isArray(item.lotsRecords) ? item.lotsRecords : [],
            source: 'ai',
          });
        }
      } else {
        runtime.lastError = llmRes.error;
      }
    }

    const names = [];
    for (const prof of present) {
      if (prof.manualLocks?.characterLocked) {
        names.push(`${prof.characterName}(手动锁定)`);
        continue;
      }
      let ev = aiEventMap.get(prof.characterKey);
      if (!ev) {
        const local = estimateLocalTurnEvent(prof, recentMessages);
        ev = { ...local, eventId: turnEventId, source: 'local' };
      }

      const stepRes = stepPsycheTurn(prof, ev, { now: nowMs, source: ev.source });
      const saved = await saveCharacterProfile(prof.characterKey, stepRes.profile);
      syncLiveInjectionIfActive(saved);
      names.push(saved.characterName);
    }

    runtime.statusMessage = `已完成本轮五层心理演化（${names.join('、')}）`;
    notifyListeners();

    if (newlyEnrolledKey) {
      bootstrapCharacter(newlyEnrolledKey, false).catch(() => {});
    }
  });
}

/* ============================================================================
 * 手动精细编辑、单路径锁定与整角色纯手动控场控制接口
 * ============================================================================ */

export async function updateCharacterFromUI(characterKey, mutator, options = {}) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await ensureSettings();
    const current = await getCharacterProfile(key);
    const draft = normalizeCharacterProfile(current);
    const res = await mutator(draft);
    const target = normalizeCharacterProfile(isPlainObject(res) ? res : draft);
    target.lots.discrepancies = recomputeLotsDiscrepancies(target.lots.records);
    target.meta.updatedAt = Date.now();
    const saved = await saveCharacterProfile(key, target);
    syncLiveInjectionIfActive(saved);
    if (typeof options.statusMessage === 'string' && options.statusMessage.trim()) {
      runtime.statusMessage = options.statusMessage.trim();
    }
    notifyListeners();
    return saved;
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

export async function applyManualInjectionNow(characterKey) {
  const settings = await ensureSettings();
  const identity = getActiveCharacterIdentity();
  const key = normalizeCharacterKey(
    characterKey || runtime.activeCharacterKey || identity?.characterKey || '',
  );
  const prof = await getCharacterProfile(key);
  runtime.activeCharacterKey = prof.characterKey;
  runtime.activeProfile = prof;
  const promptText = settings.enabled
    ? buildDirectorPrompt(prof, { maxChars: settings.maxPromptChars })
    : '';
  injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
  runtime.statusMessage = `⚡ 已将「${prof.characterName}」当前五层画像写入下一轮提示词`;
  notifyListeners();
  return promptText;
}

export async function updateSettings(nextSettings) {
  const saved = await saveSettings(nextSettings);
  runtime.settings = saved;
  runtime.settingsLoaded = true;
  syncCoexistenceFlags(saved.enabled);
  if (!saved.enabled) injectDirectorPrompt('', 1);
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

export const psycheAtlasController = Object.freeze({
  getRuntimeSnapshot,
  subscribe,
  syncActiveCharacter,
  enrollCurrentCharacter,
  ensureCharacterProfile,
  deleteCharacterProfile,
  bootstrapCharacter,
  runPostTurnEvaluation,
  updateCharacterFromUI,
  toggleCharacterManualLock,
  togglePathLock,
  unlockAllLocks,
  applyManualInjectionNow,
  updateSettings,
  indexApiModels,
  probeApiConnection,
  getAllCharacters: () => listAllCharacters(),
  getKnownSTCharacters: () => listAvailableSTCharacters(),
  exportBackupJson: () => exportAllBackup(),
  importBackupJson: async (txt) => {
    const r = await importAllBackup(txt);
    if (r.ok) {
      runtime.settings = await getSettings();
      await syncActiveCharacter({ enrollIfMissing: false });
      notifyListeners();
    }
    return r;
  },
});

if (typeof globalThis !== 'undefined') {
  globalThis.psycheAtlasIntercept = psycheAtlasIntercept;
}

async function importUiModules() {
  const modalUrl = new URL('./ui/floatingModal.js', import.meta.url);
  const drawerUrl = new URL('./ui/settingsDrawer.js', import.meta.url);
  if (modalUrl.protocol === 'http:' || modalUrl.protocol === 'https:') {
    modalUrl.searchParams.set('v', UI_VERSION);
    drawerUrl.searchParams.set('v', UI_VERSION);
  }
  const [modalMod, drawerMod] = await Promise.all([import(modalUrl.href), import(drawerUrl.href)]);
  return { modalMod, drawerMod };
}

export async function ensureAtlasUiMounted() {
  if (typeof document === 'undefined') return false;
  try {
    const { modalMod, drawerMod } = await importUiModules();
    modalMod.mountFloatingModal(psycheAtlasController);
    const ok = drawerMod.mountSettingsDrawer(psycheAtlasController);
    return Boolean(ok);
  } catch (err) {
    console.warn('[PsycheAtlas] UI mount warning:', err);
    return false;
  }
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
  runtime.initialized = false;
  runtime.settingsLoaded = false;
  runtime.settings = createDefaultSettings();
  runtime.activeCharacterKey = null;
  runtime.activeProfile = null;
  runtime.lastInjectedPrompt = '';
  runtime.lastError = null;
  runtime.statusMessage = 'PsycheAtlas 心象图谱已就绪（初始角色名录为空）';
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

  await ensureSettings();
  runtime.unbindEvents = bindSTEvents({
    onAppReady: () => {
      ensureAtlasUiMounted().catch(() => {});
      syncActiveCharacter({ enrollIfMissing: false }).catch(() => {});
    },
    onChatChanged: () => syncActiveCharacter({ enrollIfMissing: false }),
    onMessageReceived: () => {
      if (runtime.settings.autoEvaluateOnMessage) {
        runPostTurnEvaluation().catch(() => {});
      }
    },
  });

  await syncActiveCharacter({ enrollIfMissing: false });

  if (typeof document !== 'undefined') {
    const ok = await ensureAtlasUiMounted();
    if (!ok && !runtime.stopDomWatcher) {
      const timer = setInterval(() => {
        if (getSTExtensionContainer()) {
          ensureAtlasUiMounted().then((done) => {
            if (done && runtime.stopDomWatcher) runtime.stopDomWatcher();
          });
        }
      }, 450);
      const stop = () => {
        clearInterval(timer);
        runtime.stopDomWatcher = null;
      };
      runtime.stopDomWatcher = stop;
      setTimeout(stop, 15000);
    }
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const start = () => initPsycheAtlas().catch((e) => console.warn('[PsycheAtlas] init error:', e));
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
