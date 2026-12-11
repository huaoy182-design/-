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
  buildNewCharacterDiscoveryPrompt,
  buildTurnEvaluationPrompt,
  detectPresentCharacters,
  discoverLocalNewCharacters,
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
  findWorldInfoForCharacter,
  getActiveCharacterIdentity,
  getRecentMessages,
  getSTExtensionContainer,
  injectDirectorPrompt,
  listAvailableSTCharacters,
  loadAllActiveWorldInfoEntries,
  readCharacterLoreText,
} from './adapters/stBridge.js';
import { forceOpenAndResetModal, mountFloatingModal } from './ui/floatingModal.js';
import { mountSettingsDrawer } from './ui/settingsDrawer.js';

const UI_VERSION = '1.2.0';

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
 * 比对酒馆全部已启用世界书（及可选角色卡/对话摘录），为指定人物完善五层现代心理学画像（不依赖角色卡）。
 * @param {string | null} [characterKeyOverride]
 * @param {boolean} [force=false]
 * @param {{ aliases?: string[], dialogueExcerpt?: string }} [extraContext={}]
 */
export async function bootstrapCharacter(characterKeyOverride = null, force = false, extraContext = {}) {
  const identity = getActiveCharacterIdentity();
  const targetKey = normalizeCharacterKey(
    characterKeyOverride || runtime.activeCharacterKey || identity?.characterKey || '',
  );
  if (!targetKey || targetKey === 'default_character') {
    return { ok: false, message: '未选中有效人物，无法比对世界书', profile: null };
  }

  return enqueueTask(async () => {
    const settings = await ensureSettings();
    const profile = await getCharacterProfile(targetKey, {
      characterName: identity?.characterKey === targetKey ? identity?.characterName : undefined,
      characterId: identity?.characterKey === targetKey ? identity?.characterId : undefined,
    });

    if (!force && profile.meta.bootstrappedAt !== null) {
      return { ok: true, skipped: true, message: '该人物已完成五层心理建档', profile };
    }

    const lore = await readCharacterLoreText({
      characterKey: targetKey,
      characterName: profile.characterName,
      aliases: Array.isArray(extraContext?.aliases) ? extraContext.aliases : [],
    });
    const excerpt =
      typeof extraContext?.dialogueExcerpt === 'string' && extraContext.dialogueExcerpt.trim()
        ? `【出场对话摘录】\n${extraContext.dialogueExcerpt.trim()}`
        : '';
    const combinedText = [lore?.rawText || '', excerpt].filter(Boolean).join('\n\n').slice(0, 9000);

    if (!combinedText) {
      const savedPlain = await saveCharacterProfile(targetKey, profile);
      syncLiveInjectionIfActive(savedPlain);
      notifyListeners();
      return {
        ok: false,
        message: `世界书中未检索到「${profile.characterName}」的匹配词条（已保留默认档案，可手动编辑）`,
        profile: savedPlain,
      };
    }

    const nowMs = Date.now();
    let payload = null;
    /** @type {'ai' | 'local'} */
    let source = 'local';

    if (settings.api.baseUrl && settings.api.model) {
      const msgs = buildFiveLayerBootstrapPrompt(profile.characterName || lore.characterName, combinedText);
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
      payload = extractLocalFiveLayerBootstrap(profile.characterName || lore.characterName, combinedText);
      source = 'local';
    }

    const merged = applyFiveLayerBootstrap(profile, payload, { now: nowMs, source });
    const saved = await saveCharacterProfile(targetKey, merged);
    syncLiveInjectionIfActive(saved);
    runtime.lastError = null;
    const bookInfo =
      lore?.matchedWorldCount > 0 ? `命中 ${lore.matchedWorldCount} 条世界书` : '基于对话与背景';
    runtime.statusMessage = `已为「${saved.characterName}」完成五层建档（${bookInfo} · ${source === 'ai' ? 'AI解析' : '本地提取'}）`;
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
 * SillyTavern 生成前同步拦截器（完全脱离单一角色卡束缚，确保已记录人物内容随每一轮消息注入影响输出）。
 */
export async function psycheAtlasIntercept(chat, contextSize, abort, type) {
  void contextSize;
  void abort;
  try {
    if (type === 'quiet') return;
    const settings = await ensureSettings();
    syncCoexistenceFlags(settings.enabled);

    if (!settings.enabled) {
      injectDirectorPrompt('', 1);
      return;
    }

    const rawMsgs = Array.isArray(chat) && chat.length > 0 ? chat.slice(-6) : getRecentMessages(6);
    const normalizedMsgs = rawMsgs
      .map((m) => ({
        role: m?.is_user === true || m?.role === 'user' ? 'user' : 'assistant',
        name: typeof m?.name === 'string' ? m.name.trim() : '',
        content: typeof m?.mes === 'string' ? m.mes.trim() : typeof m?.content === 'string' ? m.content.trim() : '',
      }))
      .filter((m) => m.content);
    const recentText = normalizedMsgs.map((m) => m.content).join('\n');

    let allEnrolled = await listAllCharacters();

    // 若开启新人物自动识别导入：在发送前先用 0ms 本地世界书比对，若新人物刚在对话中提及则立即建档
    if (settings.autoEnrollOnChat && normalizedMsgs.length > 0) {
      const worldEntries = await loadAllActiveWorldInfoEntries();
      const newlyDiscovered = discoverLocalNewCharacters(normalizedMsgs, allEnrolled, worldEntries);
      for (const cand of newlyDiscovered.slice(0, 2)) {
        const key = normalizeCharacterKey(cand.name);
        if (await hasCharacterProfile(key)) continue;
        let prof = await getCharacterProfile(key, { characterName: cand.name, characterId: key });
        const matched = findWorldInfoForCharacter(cand.name, worldEntries, cand.aliases);
        const seedText = [matched.combinedLoreText, cand.dialogueExcerpt].filter(Boolean).join('\n\n');
        if (seedText) {
          const localPayload = extractLocalFiveLayerBootstrap(cand.name, seedText);
          prof = applyFiveLayerBootstrap(prof, localPayload, { now: Date.now(), source: 'local' });
        }
        await saveCharacterProfile(key, prof);
        if (settings.api.baseUrl && settings.api.model) {
          bootstrapCharacter(key, true, { aliases: cand.aliases, dialogueExcerpt: cand.dialogueExcerpt }).catch(() => {});
        }
      }
      if (newlyDiscovered.length > 0) {
        allEnrolled = await listAllCharacters();
      }
    }

    if (allEnrolled.length === 0) {
      injectDirectorPrompt('', 1);
      return;
    }

    const identity = getActiveCharacterIdentity();
    const preferredKey = runtime.activeCharacterKey || identity?.characterKey || '';
    let present = detectPresentCharacters(normalizedMsgs, allEnrolled, preferredKey);
    if (present.length === 0) {
      present = [allEnrolled[0]];
    }

    const targets = present.slice(0, 2);
    const perBudget = Math.floor(settings.maxPromptChars / targets.length);
    const blocks = targets
      .map((prof) => buildDirectorPrompt(prof, { maxChars: perBudget, recentText }))
      .filter(Boolean);
    const promptText = blocks.join('\n\n').slice(0, settings.maxPromptChars);

    runtime.activeCharacterKey = targets[0].characterKey;
    runtime.activeProfile = targets[0];
    injectDirectorPrompt(promptText, 1);
    runtime.lastInjectedPrompt = promptText;
    runtime.statusMessage = `已随本轮消息注入「${targets.map((t) => t.characterName).join('、')}」五层心理画像`;
    runtime.lastError = null;
    notifyListeners();
  } catch (err) {
    console.warn('[PsycheAtlas] intercept safely bypassed error:', err);
    runtime.lastError = err instanceof Error ? err.message : String(err);
    notifyListeners();
  }
}

/**
 * 回复落地后：
 * 1. 自动从最近对话识别新出场的具名人物（彻底脱离角色卡束缚），自动导入档案并比对全部世界书条目完善五层画像；
 * 2. 评估本轮事件线索与 LOTS 证据，更新在场已录入人物的动态状态。
 */
export async function runPostTurnEvaluation() {
  return enqueueTask(async () => {
    const settings = await ensureSettings();
    if (!settings.enabled) return;

    const recentMessages = getRecentMessages(6);
    if (recentMessages.length === 0) return;

    const worldEntries = await loadAllActiveWorldInfoEntries();
    let allKnown = await listAllCharacters();

    // 1. 新角色自动识别导入 + 比对世界书完善五层画像（与角色卡无关）
    const newlyImportedNames = [];
    if (settings.autoEnrollOnChat) {
      /** @type {Array<{ name: string, aliases: string[], dialogueExcerpt: string }>} */
      let discovered = [];
      if (settings.api.baseUrl && settings.api.model) {
        const candidateNames = Array.from(
          new Set(
            worldEntries
              .flatMap((e) => [e.comment, ...(e.keys || [])])
              .map((s) => (typeof s === 'string' ? s.trim() : ''))
              .filter((s) => s.length >= 2 && s.length <= 16),
          ),
        );
        const discMsgs = buildNewCharacterDiscoveryPrompt(recentMessages, allKnown, candidateNames);
        const discRes = await callAtlasLLM(settings, discMsgs, { maxTokens: 500 });
        if (discRes.ok) {
          const parsed = safeParseJson(discRes.content);
          if (parsed.ok && isPlainObject(parsed.data) && Array.isArray(parsed.data.newCharacters)) {
            discovered = parsed.data.newCharacters
              .filter((c) => isPlainObject(c) && typeof c.name === 'string' && c.name.trim().length >= 2)
              .map((c) => ({
                name: c.name.trim(),
                aliases: Array.isArray(c.aliases) ? c.aliases.filter((a) => typeof a === 'string') : [],
                dialogueExcerpt: typeof c.dialogueExcerpt === 'string' ? c.dialogueExcerpt.trim() : '',
              }));
          }
        }
      }

      if (discovered.length === 0) {
        discovered = discoverLocalNewCharacters(recentMessages, allKnown, worldEntries);
      }

      for (const cand of discovered.slice(0, 2)) {
        const key = normalizeCharacterKey(cand.name);
        if (await hasCharacterProfile(key)) continue;
        let prof = await getCharacterProfile(key, { characterName: cand.name, characterId: key });
        const matched = findWorldInfoForCharacter(cand.name, worldEntries, cand.aliases);
        const combinedLore = [
          matched.combinedLoreText,
          cand.dialogueExcerpt ? `【出场对话摘录】\n${cand.dialogueExcerpt}` : '',
        ]
          .filter(Boolean)
          .join('\n\n')
          .slice(0, 9000);

        let payload = null;
        /** @type {'ai' | 'local'} */
        let source = 'local';
        if (combinedLore && settings.api.baseUrl && settings.api.model) {
          const bootMsgs = buildFiveLayerBootstrapPrompt(cand.name, combinedLore);
          const bootRes = await callAtlasLLM(settings, bootMsgs, { timeoutMs: 24000, maxTokens: 1400 });
          if (bootRes.ok) {
            const p = safeParseJson(bootRes.content);
            if (p.ok && isPlainObject(p.data)) {
              payload = p.data;
              source = 'ai';
            }
          }
        }
        if (!payload && combinedLore) {
          payload = extractLocalFiveLayerBootstrap(cand.name, combinedLore);
          source = 'local';
        }
        if (payload) {
          prof = applyFiveLayerBootstrap(prof, payload, { now: Date.now(), source });
        }
        await saveCharacterProfile(key, prof);
        newlyImportedNames.push(prof.characterName);
      }

      if (newlyImportedNames.length > 0) {
        allKnown = await listAllCharacters();
      }
    }

    const identity = getActiveCharacterIdentity();
    const present = detectPresentCharacters(
      recentMessages,
      allKnown,
      runtime.activeCharacterKey || identity?.characterKey || '',
    );
    if (present.length === 0) {
      if (newlyImportedNames.length > 0) {
        runtime.statusMessage = `已自动识别并比对世界书导入新人物：${newlyImportedNames.join('、')}`;
        notifyListeners();
      }
      return;
    }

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

    const importNote = newlyImportedNames.length > 0 ? `新导入「${newlyImportedNames.join('、')}」并比对世界书；` : '';
    runtime.statusMessage = `${importNote}已更新本轮五层心理演化（${names.join('、')}）`;
    notifyListeners();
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
  openPhone: async () => {
    if (typeof document !== 'undefined') {
      mountFloatingModal(psycheAtlasController);
    }
    await forceOpenAndResetModal();
  },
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
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const start = () => initPsycheAtlas().catch((e) => console.warn('[PsycheAtlas] init error:', e));
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
