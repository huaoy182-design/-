/**
 * @fileoverview HumanPulse（心脉）SillyTavern 扩展主控入口与多角色情绪生命周期编排器。
 *
 * 核心双轨闭环：
 * 1. 生成前同步拦截器 `globalThis.humanPulseIntercept`：
 *    - 推进真实/模拟经过时间（自动累积分离思念值 `longing`、按半衰期衰减害羞/怒气/顽固委屈）；
 *    - 实时重算理智防线 `inhibition`、每 1 点连续具身定量指标与 `>=85 / <=14` 极端爆发接管指令；
 *    - 注入紧贴最新对话深度的 `[心脉·实时情绪与具身表演导演]` 提示词块。
 * 2. 回复后异步多角色自动调参队列（`onMessageReceived`）：
 *    - 自动扫描本轮对话中出场的全部已建档角色（单聊主角色 + 对话提及的已有角色）；
 *    - 优先调用主力 API 批量评估各角色增量（未配 API 或断网时自动降级本地韵律估算）；
 *    - 经 4 重防极端数学护栏限幅阻尼后写入各角色独立 IndexedDB 档案，并推送脉搏日志刷新悬浮窗。
 */

import {
  AFFECT_KEYS,
  AFFECT_SPECS,
  clamp,
  createDefaultCharacterState,
  createDefaultSettings,
  deriveRelationshipStage,
  isPlainObject,
  normalizeCharacterKey,
  normalizeCharacterState,
  normalizeSettings,
  round1,
} from './core/schema.js';
import {
  applyAffectTurn,
  applyTemporalEvolution,
  computeDominantEmotion,
  computeInhibition,
} from './core/affectEngine.js';
import { buildDirectorPrompt } from './core/expressionDirector.js';
import {
  applyCharacterBootstrapState,
  buildCharacterBootstrapPrompt,
  buildMultiCharacterTunePrompt,
  detectPresentCharacters,
  estimateLocalTurnDeltas,
  extractLocalBootstrap,
  safeParseJson,
} from './core/autoTuner.js';
import {
  clearMemoryBackend,
  deleteCharacterState,
  exportAllBackup,
  getCharacterState,
  getSettings,
  hasCharacterState,
  importAllBackup,
  listAllCharacters,
  saveCharacterState,
  saveSettings,
} from './adapters/storageIdb.js';
import {
  callPulseLLM,
  fetchAvailableModels,
  testPulseApiConnection,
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

const UI_VERSION = '1.2.0';

const runtime = {
  initialized: false,
  settingsLoaded: false,
  settings: createDefaultSettings(),
  activeCharacterKey: null,
  activeState: null,
  lastInjectedPrompt: '',
  statusMessage: 'HumanPulse 心脉引擎已就绪',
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

function syncCoexistenceFlag(enabled) {
  if (typeof globalThis !== 'undefined') {
    globalThis.__HUMAN_PULSE_ACTIVE__ = Boolean(enabled);
  }
}

function enqueueTask(taskFn) {
  const next = runtime.serialQueue.then(() => taskFn());
  runtime.serialQueue = next.catch((err) => {
    console.warn('[HumanPulse] serial task caught error:', err);
  });
  return next;
}

export async function waitForPulseQueue() {
  await runtime.serialQueue;
}

export function getEffectiveDate(settingsOverride) {
  const s = settingsOverride ? normalizeSettings(settingsOverride) : runtime.settings;
  if (s.enableTimeOverride && typeof s.simulatedTimeMs === 'number' && s.simulatedTimeMs > 0) {
    return new Date(s.simulatedTimeMs);
  }
  return new Date();
}

async function ensureSettings() {
  if (!runtime.settingsLoaded) {
    runtime.settings = await getSettings();
    runtime.settingsLoaded = true;
    syncCoexistenceFlag(runtime.settings.enabled);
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
    activeState: runtime.activeState ? normalizeCharacterState(runtime.activeState) : null,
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

/**
 * 从角色卡与世界书初始化或重读角色性格基底与作息。
 * @param {string | null} [characterKeyOverride]
 * @param {boolean} [force=false]
 */
export async function bootstrapCharacter(characterKeyOverride = null, force = false) {
  const identity = getActiveCharacterIdentity();
  const targetKey = normalizeCharacterKey(
    characterKeyOverride || runtime.activeCharacterKey || identity?.characterKey || '',
  );
  if (!targetKey || targetKey === 'default_character') {
    return { ok: false, message: '当前未选中有效角色，无法读取世界书' };
  }

  return enqueueTask(async () => {
    const settings = await ensureSettings();
    const state = await getCharacterState(targetKey, {
      characterName: identity?.characterKey === targetKey ? identity?.characterName : undefined,
      characterId: identity?.characterKey === targetKey ? identity?.characterId : undefined,
    });

    if (!force && state.meta.bootstrappedAt !== null) {
      return { ok: true, skipped: true, message: '该角色已完成建档', state };
    }

    const lore = await readCharacterLoreText({ characterKey: targetKey });
    if (!lore || !lore.rawText) {
      const savedPlain = await saveCharacterState(targetKey, state);
      if (runtime.activeCharacterKey === targetKey) runtime.activeState = savedPlain;
      notifyListeners();
      return { ok: false, message: '未检测到可提取的角色卡描述或关联世界书设定', state: savedPlain };
    }

    const nowMs = getEffectiveDate(settings).getTime();
    let payload = null;
    /** @type {'ai' | 'local'} */
    let source = 'local';

    if (settings.api.baseUrl && settings.api.model) {
      const msgs = buildCharacterBootstrapPrompt(lore.characterName || state.characterName, lore.rawText);
      const llmRes = await callPulseLLM(settings, msgs, { timeoutMs: 22000 });
      if (llmRes.ok) {
        const parsed = safeParseJson(llmRes.content);
        if (parsed.ok && isPlainObject(parsed.data)) {
          payload = parsed.data;
          source = 'ai';
        }
      }
    }

    if (!payload) {
      payload = extractLocalBootstrap(lore.characterName || state.characterName, lore.rawText);
      source = 'local';
    }

    const bootstrapped = applyCharacterBootstrapState(state, payload, { now: nowMs, source });
    const saved = await saveCharacterState(targetKey, bootstrapped);
    if (runtime.activeCharacterKey === targetKey) {
      runtime.activeState = saved;
    }
    runtime.lastError = null;
    runtime.statusMessage = `已为「${saved.characterName}」完成世界书情绪基底建档（${source === 'ai' ? 'AI深度解析' : '本地规则提取'}）`;
    notifyListeners();
    return { ok: true, source, message: runtime.statusMessage, state: saved };
  });
}

/**
 * 同步酒馆当前活跃角色：
 * - 默认（`enrollIfMissing = false`）仅加载**已录入档案库**的角色，绝不在初始打开页面时擅自预建角色，保证初始面板为空；
 * - 当用户主动点击「录入角色」或开启自动建档并实际发生新角色对话时，传入 `enrollIfMissing = true` 完成建档与世界书读取。
 *
 * @param {{ enrollIfMissing?: boolean }} [options={}]
 */
export async function syncActiveCharacter(options = {}) {
  try {
    const enrollIfMissing = options?.enrollIfMissing === true;
    const settings = await ensureSettings();
    const identity = getActiveCharacterIdentity();
    if (!identity) {
      runtime.activeCharacterKey = null;
      runtime.activeState = null;
      injectDirectorPrompt('', 1);
      notifyListeners();
      return null;
    }

    const existed = await hasCharacterState(identity.characterKey);
    if (!existed && !enrollIfMissing) {
      runtime.activeCharacterKey = null;
      runtime.activeState = null;
      injectDirectorPrompt('', 1);
      notifyListeners();
      return null;
    }

    const nowMs = getEffectiveDate(settings).getTime();
    let state = await getCharacterState(identity.characterKey, {
      characterName: identity.characterName,
      characterId: identity.characterId,
      now: nowMs,
    });

    if (!existed) {
      state = await saveCharacterState(identity.characterKey, state);
    }

    runtime.activeCharacterKey = identity.characterKey;
    runtime.activeState = state;
    notifyListeners();

    if (
      !existed &&
      settings.enabled &&
      settings.autoBootstrapFromWorldInfo &&
      state.meta.bootstrappedAt === null &&
      state.meta.turnCount === 0
    ) {
      bootstrapCharacter(identity.characterKey, false).catch(() => {});
    }
    return state;
  } catch (err) {
    console.warn('[HumanPulse] syncActiveCharacter error:', err);
    return null;
  }
}

/**
 * 一键录入酒馆当前打开的聊天角色，并可选立即从角色卡/世界书提取性格基底。
 * @param {{ readWorldInfo?: boolean }} [options={}]
 */
export async function enrollCurrentCharacter(options = {}) {
  const readWorldInfo = options?.readWorldInfo !== false;
  const identity = getActiveCharacterIdentity();
  if (!identity) {
    return { ok: false, message: '当前未打开任何酒馆角色聊天，请使用手动输入角色名录入', state: null };
  }
  const state = await syncActiveCharacter({ enrollIfMissing: true });
  if (!state) {
    return { ok: false, message: '录入当前角色失败', state: null };
  }
  if (readWorldInfo) {
    const bootRes = await bootstrapCharacter(identity.characterKey, true);
    if (bootRes.state) {
      return { ok: true, message: bootRes.message, state: bootRes.state };
    }
  }
  runtime.statusMessage = `已录入角色「${state.characterName}」，点击角色卡片即可查看与调整属性`;
  notifyListeners();
  return { ok: true, message: runtime.statusMessage, state };
}

/**
 * 手动录入某个故事出场角色的独立档案。
 */
export async function ensureCharacterProfile(characterKeyOrName, displayName = '', options = {}) {
  const key = normalizeCharacterKey(characterKeyOrName || displayName);
  const settings = await ensureSettings();
  const nowMs = getEffectiveDate(settings).getTime();
  const state = await getCharacterState(key, {
    characterName: displayName || key,
    characterId: key,
    now: nowMs,
  });
  let saved = await saveCharacterState(key, state);
  const identity = getActiveCharacterIdentity();
  if (identity && identity.characterKey === saved.characterKey) {
    runtime.activeCharacterKey = saved.characterKey;
    runtime.activeState = saved;
  }
  if (options?.readWorldInfo === true) {
    const boot = await bootstrapCharacter(saved.characterKey, true);
    if (boot.state) saved = boot.state;
  } else {
    runtime.statusMessage = `已录入角色「${saved.characterName}」，点击该角色即可查看属性`;
    notifyListeners();
  }
  return saved;
}

/**
 * 从已录入列表中移除指定角色档案。
 * @param {string} characterKey
 */
export async function deleteCharacterProfile(characterKey) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await deleteCharacterState(key);
    if (runtime.activeCharacterKey === key) {
      runtime.activeCharacterKey = null;
      runtime.activeState = null;
      injectDirectorPrompt('', 1);
    }
    runtime.statusMessage = '已移除该角色的情绪档案';
    notifyListeners();
    return true;
  });
}

/**
 * SillyTavern 全局生成前拦截器（与 `manifest.json` 中 `generate_interceptor` 严格同名）。
 */
export async function humanPulseIntercept(chat, contextSize, abort, type) {
  void contextSize;
  void abort;

  try {
    if (type === 'quiet') return;

    const settings = await ensureSettings();
    syncCoexistenceFlag(settings.enabled);
    const identity = getActiveCharacterIdentity();

    if (!settings.enabled || !identity) {
      injectDirectorPrompt('', 1);
      return;
    }

    const existedBefore = await hasCharacterState(identity.characterKey);
    if (!existedBefore && !settings.autoBootstrapFromWorldInfo) {
      // 未录入且关闭了新角色自动建档时，保持空白不注入
      injectDirectorPrompt('', 1);
      return;
    }

    const effDate = getEffectiveDate(settings);
    const nowMs = effDate.getTime();

    const evolvedState = await enqueueTask(async () => {
      const current = await getCharacterState(identity.characterKey, {
        characterName: identity.characterName,
        characterId: identity.characterId,
        now: nowMs,
      });
      const { state: afterTime, elapsedHours, deltas } = applyTemporalEvolution(current, nowMs);

      // 若经历了明显分离（如 > 2 小时）且产生了思念增长或情绪回落，记录一条时间演化脉搏
      const hasNotableShift = Object.values(deltas || {}).some((d) => Math.abs(d) >= 2);
      if (elapsedHours >= 2 && hasNotableShift) {
        const dom = computeDominantEmotion(afterTime);
        afterTime.history = [
          ...(afterTime.history || []).slice(-29),
          {
            id: `time_${nowMs}`,
            timestamp: nowMs,
            source: 'time',
            reason: `距上次互动经过 ${elapsedHours.toFixed(1)} 小时（分离思念与稳态演化）`,
            appliedDeltas: deltas,
            dominantEmotion: dom.key,
          },
        ];
      }
      return saveCharacterState(identity.characterKey, afterTime);
    });

    if (!existedBefore && settings.autoBootstrapFromWorldInfo) {
      bootstrapCharacter(identity.characterKey, false).catch(() => {});
    }

    runtime.activeCharacterKey = identity.characterKey;
    runtime.activeState = evolvedState;

    const directorPrompt = buildDirectorPrompt(evolvedState, {
      currentDate: effDate,
      maxChars: settings.maxPromptChars,
    });
    injectDirectorPrompt(directorPrompt, 1);
    runtime.lastInjectedPrompt = directorPrompt;
    const dom = computeDominantEmotion(evolvedState);
    runtime.statusMessage = `已注入「${evolvedState.characterName}」导演指令（${dom.icon}${dom.label} ${dom.value} · ${dom.zoneLabel}）`;
    runtime.lastError = null;
    notifyListeners();
  } catch (err) {
    console.warn('[HumanPulse] humanPulseIntercept bypassed error safely:', err);
    runtime.lastError = err instanceof Error ? err.message : String(err);
    notifyListeners();
  }
}

/**
 * 回复落地后：自动识别在场的已有角色（若开启新角色自动录入则自动建档当前主角色），通过 AI 严格按规则更新每个角色的情绪参数。
 */
export async function runAutoTuneForRecentChat() {
  return enqueueTask(async () => {
    const settings = await ensureSettings();
    if (!settings.enabled) return;

    const identity = getActiveCharacterIdentity();
    const recentMessages = getRecentMessages(6);
    if (recentMessages.length === 0) return;

    let newlyAutoEnrolledKey = null;
    if (identity) {
      const existed = await hasCharacterState(identity.characterKey);
      if (!existed && settings.autoBootstrapFromWorldInfo) {
        const init = await getCharacterState(identity.characterKey, {
          characterName: identity.characterName,
          characterId: identity.characterId,
        });
        await saveCharacterState(identity.characterKey, init);
        newlyAutoEnrolledKey = identity.characterKey;
      }
    }

    const allKnown = await listAllCharacters();
    const present = detectPresentCharacters(
      recentMessages,
      allKnown,
      identity?.characterKey || runtime.activeCharacterKey || '',
    );
    if (present.length === 0) return;

    const nowMs = getEffectiveDate(settings).getTime();
    const unlockedPresent = present.filter((p) => !p.manualLocks?.characterLocked);
    /** @type {Map<string, { deltas: Record<string, number>, reason: string, isSincereComfort: boolean, source: 'ai' | 'local' }>} */
    const updateMap = new Map();

    // 1. 优先调用主力 API 对所有未整角色锁定的在场角色一次性批量推理调参
    if (unlockedPresent.length > 0 && settings.api.baseUrl && settings.api.model) {
      const promptMsgs = buildMultiCharacterTunePrompt(unlockedPresent, recentMessages);
      const llmRes = await callPulseLLM(settings, promptMsgs);
      if (llmRes.ok) {
        const parsed = safeParseJson(llmRes.content);
        const updatesArr =
          parsed.ok && isPlainObject(parsed.data) && Array.isArray(parsed.data.updates)
            ? parsed.data.updates
            : [];
        for (const item of updatesArr) {
          if (!isPlainObject(item)) continue;
          const rawKey = String(item.characterKey || item.characterName || '').trim();
          if (!rawKey) continue;
          const matched = unlockedPresent.find(
            (p) =>
              p.characterKey.toLowerCase() === rawKey.toLowerCase() ||
              p.characterName.toLowerCase() === rawKey.toLowerCase(),
          );
          const targetCharacter = matched || (unlockedPresent.length === 1 ? unlockedPresent[0] : null);
          if (!targetCharacter) continue;
          updateMap.set(targetCharacter.characterKey, {
            deltas: isPlainObject(item.deltas) ? item.deltas : {},
            reason: typeof item.reason === 'string' ? item.reason.trim() : 'AI 对话情绪演化',
            isSincereComfort: item.isSincereComfort === true,
            source: 'ai',
          });
        }
      } else {
        runtime.lastError = llmRes.error;
      }
    }

    // 2. 对未获取到 AI 结果的在场角色使用纯本地韵律降级估算（保证 100% 不断链，且严格遵守单参数/全角色手动锁）
    const tunedNames = [];
    for (const charState of present) {
      if (charState.manualLocks?.characterLocked) {
        tunedNames.push(`${charState.characterName}(手动锁定)`);
        continue;
      }
      let plan = updateMap.get(charState.characterKey);
      if (!plan) {
        const local = estimateLocalTurnDeltas(charState, recentMessages);
        plan = {
          deltas: local.deltas,
          reason: local.reason,
          isSincereComfort: local.isSincereComfort,
          source: 'local',
        };
      }

      const { state: nextState } = applyAffectTurn(charState, plan.deltas, {
        now: nowMs,
        sensitivity: settings.sensitivity,
        source: plan.source,
        reason: plan.reason,
        isSincereComfort: plan.isSincereComfort,
      });

      const saved = await saveCharacterState(charState.characterKey, nextState);
      if (runtime.activeCharacterKey === saved.characterKey) {
        runtime.activeState = saved;
      }
      tunedNames.push(saved.characterName);
    }

    runtime.statusMessage = `已完成本轮情绪自动调参（角色：${tunedNames.join('、')}）`;
    notifyListeners();
    if (newlyAutoEnrolledKey) {
      bootstrapCharacter(newlyAutoEnrolledKey, false).catch(() => {});
    }
  });
}

/* ============================================================================
 * 暴露给悬浮窗与设置面板的交互控制方法（支持任意手动调参、单参数锁定与整角色纯手动控场）
 * ============================================================================ */

function syncLiveInjectionIfActive(savedState) {
  if (!savedState || runtime.activeCharacterKey !== savedState.characterKey) return;
  runtime.activeState = savedState;
  if (!runtime.settings.enabled) {
    injectDirectorPrompt('', 1);
    return;
  }
  const effDate = getEffectiveDate(runtime.settings);
  const promptText = buildDirectorPrompt(savedState, {
    currentDate: effDate,
    maxChars: runtime.settings.maxPromptChars,
  });
  injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
}

/**
 * 通用 UI 手动状态修改器：
 * - 自动同步亲密度对应的关系阶段 `relationshipStage`；
 * - 若情绪数值发生手动变动，刷新 `lastInteractionAt` 防止下一条消息发送前被时间衰减覆盖；
 * - 若为当前活跃角色，0ms 同步刷新酒馆扩展注入提示词。
 *
 * @param {string} characterKey
 * @param {(draft: any) => any} mutator
 * @param {{ logReason?: string, touchInteractionTime?: boolean }} [options={}]
 */
export async function updateCharacterFromUI(characterKey, mutator, options = {}) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    await ensureSettings();
    const current = await getCharacterState(key);
    const beforeAffect = { ...current.affect };
    const draft = normalizeCharacterState(current);
    const res = await mutator(draft);
    const target = normalizeCharacterState(isPlainObject(res) ? res : draft);
    const effDate = getEffectiveDate(runtime.settings);
    const nowMs = effDate.getTime();

    const inhib = computeInhibition(target, effDate);
    if (!inhib.breakdown.isOverridden) {
      target.affect.inhibition = inhib.inhibition;
    }
    target.relationshipStage = deriveRelationshipStage(target.affect.intimacy);

    /** @type {Record<string, number>} */
    const manualDeltas = {};
    for (const k of AFFECT_KEYS) {
      const diff = round1(target.affect[k] - beforeAffect[k]);
      if (diff !== 0) manualDeltas[k] = diff;
    }

    const hasAffectChange = Object.keys(manualDeltas).length > 0;
    if (hasAffectChange && options.touchInteractionTime !== false) {
      target.meta.lastInteractionAt = nowMs;
      target.meta.lastSeparationHours = 0;
    }
    target.meta.updatedAt = Date.now();

    if (typeof options.logReason === 'string' && options.logReason.trim() && hasAffectChange) {
      const dom = computeDominantEmotion(target);
      target.history = [
        ...(target.history || []).slice(-29),
        {
          id: `manual_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
          timestamp: nowMs,
          source: 'manual',
          reason: options.logReason.trim(),
          appliedDeltas: manualDeltas,
          dominantEmotion: dom.key,
        },
      ];
    }

    const saved = await saveCharacterState(key, target);
    syncLiveInjectionIfActive(saved);
    if (typeof options.logReason === 'string' && options.logReason.trim()) {
      runtime.statusMessage = options.logReason.trim();
    }
    notifyListeners();
    return saved;
  });
}

/**
 * 手动精确设置某角色任意单个情绪维度的值（支持直接手输数字、±1 微调、可选同时锁定该维度）。
 * @param {string} characterKey
 * @param {string} affectKey
 * @param {number} rawValue
 * @param {{ pinLock?: boolean, recordLog?: boolean }} [options={}]
 */
export async function setCharacterAffectValue(characterKey, affectKey, rawValue, options = {}) {
  const spec = AFFECT_SPECS[affectKey];
  if (!spec) throw new Error(`Unknown affect key: ${affectKey}`);
  const val = round1(clamp(rawValue, spec.min, spec.max, spec.defaultVal));

  return updateCharacterFromUI(
    characterKey,
    (draft) => {
      if (affectKey === 'inhibition') {
        draft.affect.inhibitionOverride = val;
        draft.affect.inhibition = val;
      } else {
        draft.affect[affectKey] = val;
      }
      if (options.pinLock === true && !draft.manualLocks.lockedAffectKeys.includes(affectKey)) {
        draft.manualLocks.lockedAffectKeys.push(affectKey);
      }
      return draft;
    },
    {
      logReason: options.recordLog ? `手动调整「${spec.label}」至 ${val} 点` : undefined,
    },
  );
}

/**
 * 切换或设置某角色的「纯手动控场模式」（开启后冻结 AI 与时间对该角色的所有自动参数增减）。
 * @param {string} characterKey
 * @param {boolean} [forceLocked]
 */
export async function toggleCharacterManualMode(characterKey, forceLocked) {
  return updateCharacterFromUI(
    characterKey,
    (draft) => {
      const nextLocked =
        typeof forceLocked === 'boolean' ? forceLocked : !draft.manualLocks.characterLocked;
      draft.manualLocks.characterLocked = nextLocked;
      runtime.statusMessage = nextLocked
        ? `🖐️ 已为「${draft.characterName}」开启纯手动控场锁定（AI 与时间不再自动改写其参数）`
        : `🤖 已为「${draft.characterName}」恢复 AI 随对话自动调参模式（仍可随时手动微调）`;
      return draft;
    },
    { touchInteractionTime: false },
  );
}

/**
 * 切换或设置某角色单个情绪维度的独立锁定状态（锁定后仅该维度保持手动值，其余维度继续随 AI 演化）。
 * @param {string} characterKey
 * @param {string} affectKey
 * @param {boolean} [forceLocked]
 */
export async function toggleAffectKeyLock(characterKey, affectKey, forceLocked) {
  const spec = AFFECT_SPECS[affectKey];
  if (!spec) throw new Error(`Unknown affect key: ${affectKey}`);

  return updateCharacterFromUI(
    characterKey,
    (draft) => {
      const list = Array.isArray(draft.manualLocks.lockedAffectKeys)
        ? [...draft.manualLocks.lockedAffectKeys]
        : [];
      const has = list.includes(affectKey);
      const shouldLock = typeof forceLocked === 'boolean' ? forceLocked : !has;
      if (shouldLock && !has) {
        list.push(affectKey);
        if (affectKey === 'inhibition' && draft.affect.inhibitionOverride === null) {
          draft.affect.inhibitionOverride = draft.affect.inhibition;
        }
      } else if (!shouldLock) {
        const idx = list.indexOf(affectKey);
        if (idx >= 0) list.splice(idx, 1);
        if (affectKey === 'inhibition') {
          draft.affect.inhibitionOverride = null;
        }
      }
      draft.manualLocks.lockedAffectKeys = list;
      runtime.statusMessage = shouldLock
        ? `🔒 已锁定「${draft.characterName}」的 ${spec.label} = ${draft.affect[affectKey]} 点（AI 不会改写此项）`
        : `🔓 已解锁「${draft.characterName}」的 ${spec.label}（恢复随对话自然演化）`;
      return draft;
    },
    { touchInteractionTime: false },
  );
}

/**
 * 一键解除某角色的所有手动单参数锁与整角色锁定。
 * @param {string} characterKey
 */
export async function unlockAllAffectKeys(characterKey) {
  return updateCharacterFromUI(
    characterKey,
    (draft) => {
      draft.manualLocks = { characterLocked: false, lockedAffectKeys: [] };
      draft.affect.inhibitionOverride = null;
      runtime.statusMessage = `🔓 已解除「${draft.characterName}」全部手动参数锁定`;
      return draft;
    },
    { touchInteractionTime: false },
  );
}

/**
 * 立即把指定（或当前活跃）角色的最新手动参数重新编译并写入酒馆提示词注入槽位。
 * @param {string} [characterKey]
 */
export async function applyManualInjectionNow(characterKey) {
  const settings = await ensureSettings();
  const identity = getActiveCharacterIdentity();
  const key = normalizeCharacterKey(
    characterKey || runtime.activeCharacterKey || identity?.characterKey || '',
  );
  const state = await getCharacterState(key);
  runtime.activeCharacterKey = state.characterKey;
  runtime.activeState = state;
  const effDate = getEffectiveDate(settings);
  const promptText = settings.enabled
    ? buildDirectorPrompt(state, { currentDate: effDate, maxChars: settings.maxPromptChars })
    : '';
  injectDirectorPrompt(promptText, 1);
  runtime.lastInjectedPrompt = promptText;
  const dom = computeDominantEmotion(state);
  runtime.statusMessage = `⚡ 已将「${state.characterName}」当前手动参数立即写入下一轮提示词（${dom.icon}${dom.label} ${dom.value} 点）`;
  notifyListeners();
  return promptText;
}

export async function simulateSeparationHours(characterKey, hours = 72) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    const current = await getCharacterState(key);
    const nowMs = getEffectiveDate(runtime.settings).getTime();
    // 若当前亲密度还是初始陌生人，自动提升到熟人/暧昧门槛以便直观体验思念累积
    if (current.affect.intimacy < 45) {
      current.affect.intimacy = 68;
    }
    current.meta.lastInteractionAt = nowMs - Math.round(hours * 3600000);
    current.meta.updatedAt = current.meta.lastInteractionAt;
    current.meta.lastSeparationHours = 0;
    const origCharLocked = current.manualLocks?.characterLocked === true;
    const tempForSim = origCharLocked
      ? { ...current, manualLocks: { ...current.manualLocks, characterLocked: false } }
      : current;
    const { state: evolved, deltas } = applyTemporalEvolution(tempForSim, nowMs);
    if (origCharLocked) {
      evolved.manualLocks.characterLocked = true;
    }
    const dom = computeDominantEmotion(evolved);
    evolved.history = [
      ...(evolved.history || []).slice(-29),
      {
        id: `sim_sep_${Date.now()}`,
        timestamp: nowMs,
        source: 'manual',
        reason: `沙盒模拟：分别 ${hours} 小时重逢前夕`,
        appliedDeltas: deltas,
        dominantEmotion: dom.key,
      },
    ];
    const saved = await saveCharacterState(key, evolved);
    syncLiveInjectionIfActive(saved);
    runtime.statusMessage = `已模拟「${saved.characterName}」分别 ${hours} 小时（当前思念值 ${saved.affect.longing} 点）`;
    notifyListeners();
    return saved;
  });
}

export async function applyManualScenario(characterKey, rawDeltas, reason, extraOpts = {}) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    const current = await getCharacterState(key);
    const nowMs = getEffectiveDate(runtime.settings).getTime();
    const { state: next } = applyAffectTurn(current, rawDeltas, {
      now: nowMs,
      sensitivity: runtime.settings.sensitivity,
      source: 'manual',
      reason,
      ...extraOpts,
    });
    const saved = await saveCharacterState(key, next);
    syncLiveInjectionIfActive(saved);
    runtime.statusMessage = reason;
    notifyListeners();
    return saved;
  });
}

export async function resetCharacterToBaseline(characterKey) {
  const key = normalizeCharacterKey(characterKey);
  return enqueueTask(async () => {
    const current = await getCharacterState(key);
    const freshAffect = createDefaultCharacterState().affect;
    freshAffect.intimacy = current.affect.intimacy;
    freshAffect.valence = current.profile.baselines.valence;
    freshAffect.arousal = current.profile.baselines.arousal;
    freshAffect.energy = current.profile.baselines.energy;
    freshAffect.trust = current.profile.baselines.trust;
    freshAffect.vulnerability = current.profile.baselines.vulnerability;
    current.affect = freshAffect;
    current.meta.reunionPending = false;
    current.meta.updatedAt = Date.now();
    current.meta.lastInteractionAt = getEffectiveDate(runtime.settings).getTime();
    const inhib = computeInhibition(current, getEffectiveDate(runtime.settings));
    current.affect.inhibition = inhib.inhibition;

    const saved = await saveCharacterState(key, current);
    syncLiveInjectionIfActive(saved);
    runtime.statusMessage = `已将「${saved.characterName}」瞬时情绪恢复至个人基准线（保留亲密度与性格基底）`;
    notifyListeners();
    return saved;
  });
}

export async function updateSettings(nextSettings) {
  const saved = await saveSettings(nextSettings);
  runtime.settings = saved;
  runtime.settingsLoaded = true;
  syncCoexistenceFlag(saved.enabled);
  if (!saved.enabled) {
    injectDirectorPrompt('', 1);
  }
  runtime.statusMessage = 'HumanPulse 配置已保存并生效';
  notifyListeners();
  return saved;
}

export async function indexApiModels() {
  const s = await ensureSettings();
  return fetchAvailableModels(s);
}

export async function probeApiConnection() {
  const s = await ensureSettings();
  return testPulseApiConnection(s);
}

export const humanPulseController = Object.freeze({
  getRuntimeSnapshot,
  subscribe,
  getEffectiveDate,
  syncActiveCharacter,
  enrollCurrentCharacter,
  ensureCharacterProfile,
  deleteCharacterProfile,
  bootstrapCharacter,
  runAutoTuneForRecentChat,
  updateCharacterFromUI,
  setCharacterAffectValue,
  toggleCharacterManualMode,
  toggleAffectKeyLock,
  unlockAllAffectKeys,
  applyManualInjectionNow,
  simulateSeparationHours,
  applyManualScenario,
  resetCharacterToBaseline,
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
      await syncActiveCharacter();
      notifyListeners();
    }
    return r;
  },
});

if (typeof globalThis !== 'undefined') {
  globalThis.humanPulseIntercept = humanPulseIntercept;
}

async function importUiModules() {
  const hudUrl = new URL('./ui/floatingHud.js', import.meta.url);
  const drawerUrl = new URL('./ui/settingsDrawer.js', import.meta.url);
  if (hudUrl.protocol === 'http:' || hudUrl.protocol === 'https:') {
    hudUrl.searchParams.set('v', UI_VERSION);
    drawerUrl.searchParams.set('v', UI_VERSION);
  }
  const [hudMod, drawerMod] = await Promise.all([import(hudUrl.href), import(drawerUrl.href)]);
  return { hudMod, drawerMod };
}

export async function ensurePulseUiMounted() {
  if (typeof document === 'undefined') return false;
  try {
    const { hudMod, drawerMod } = await importUiModules();
    hudMod.mountFloatingHud(humanPulseController);
    const drawerOk = drawerMod.mountSettingsDrawer(humanPulseController);
    return Boolean(drawerOk);
  } catch (err) {
    console.warn('[HumanPulse] UI mount warning:', err);
    return false;
  }
}

export function resetPulseRuntimeForTests() {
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
  runtime.activeState = null;
  runtime.lastInjectedPrompt = '';
  runtime.lastError = null;
  runtime.statusMessage = 'HumanPulse 心脉引擎已就绪';
  runtime.listeners.clear();
  runtime.serialQueue = Promise.resolve();
  clearMemoryBackend();
}

export async function initHumanPulse() {
  if (runtime.initialized) {
    await ensurePulseUiMounted();
    return;
  }
  runtime.initialized = true;

  await ensureSettings();
  runtime.unbindEvents = bindSTEvents({
    onAppReady: () => {
      ensurePulseUiMounted().catch(() => {});
      syncActiveCharacter().catch(() => {});
    },
    onChatChanged: () => syncActiveCharacter(),
    onMessageReceived: () => {
      if (runtime.settings.autoTuneOnMessage) {
        runAutoTuneForRecentChat().catch(() => {});
      }
    },
  });

  await syncActiveCharacter();

  if (typeof document !== 'undefined') {
    const ok = await ensurePulseUiMounted();
    if (!ok && !runtime.stopDomWatcher) {
      const timer = setInterval(() => {
        if (getSTExtensionContainer()) {
          ensurePulseUiMounted().then((done) => {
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
  const start = () => initHumanPulse().catch((e) => console.warn('[HumanPulse] init error:', e));
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}
