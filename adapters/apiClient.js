/**
 * @fileoverview HumanPulse 单主力 API 客户端：支持 OpenAI 兼容聊天调用、自动 `/models` 模型索引、
 * 瞬态 429/503 重试与精准中文错误诊断（零崩溃降级）。
 */

import { clamp, isPlainObject, normalizeSettings } from '../core/schema.js';

const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);

/**
 * 精准中文 API 错误诊断器。
 * @param {unknown} err
 * @param {{ status?: number } | null} response
 * @param {string} [bodyText='']
 * @returns {string}
 */
export function diagnoseApiError(err, response, bodyText = '') {
  let detail = '';
  if (typeof bodyText === 'string' && bodyText.trim()) {
    try {
      const parsed = JSON.parse(bodyText);
      if (isPlainObject(parsed)) {
        detail =
          (isPlainObject(parsed.error) && typeof parsed.error.message === 'string' && parsed.error.message) ||
          (typeof parsed.message === 'string' && parsed.message) ||
          '';
      }
    } catch {
      detail = bodyText.trim().slice(0, 120);
    }
  }
  const suffix = detail ? `（${detail.slice(0, 120)}）` : '';

  if (response && typeof response.status === 'number') {
    const s = response.status;
    if (s === 401 || s === 403) return `HTTP ${s}：API Key 无效、未授权或额度不足${suffix}`;
    if (s === 404) return `HTTP 404：Base URL 路径错误（请确认末尾含 /v1）或模型名不存在${suffix}`;
    if (s === 429) return `HTTP 429：请求触发限流，请稍后再试${suffix}`;
    if (s >= 500) return `HTTP ${s}：上游推理服务端异常${suffix}`;
    return `HTTP ${s}：请求失败${suffix}`;
  }

  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  if (name === 'AbortError' || /abort|timeout/i.test(msg)) {
    return '请求超时（AbortError），请检查网络或适当调大超时秒数';
  }
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return 'TypeError: Failed to fetch（网络连接失败或浏览器 CORS 跨域拦截，请检查反代/跨域头设置）';
  }
  return `请求异常：${msg || '未知网络错误'}`;
}

/**
 * 带 AbortController 超时保护的 fetch。
 */
export async function fetchWithTimeout(url, init, timeoutMs, fetchImpl) {
  const fn = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof fn !== 'function') {
    throw new Error('当前环境未提供 fetch 实现');
  }
  const safeTimeout = clamp(timeoutMs, 500, 120000, 15000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  try {
    return await fn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function buildHeaders(apiConfig, includeJsonContentType = true) {
  /** @type {Record<string, string>} */
  const headers = {
    Accept: 'application/json',
    ...(apiConfig.extraHeaders || {}),
  };
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (apiConfig.apiKey) {
    headers.Authorization = `Bearer ${apiConfig.apiKey}`;
  }
  return headers;
}

/**
 * 自动索引主力 API 的可用模型名列表（`GET {baseUrl}/models`）。
 * 兼容 `{ data: [{ id }] }`、`{ models: [{ id | name }] }` 与字符串数组。
 *
 * @param {unknown} rawSettings
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options={}]
 */
export async function fetchAvailableModels(rawSettings, options = {}) {
  const settings = normalizeSettings(rawSettings);
  const { api } = settings;
  if (!api.baseUrl) {
    return { ok: false, models: [], latencyMs: 0, message: '请先填写主力 API 的 Base URL' };
  }

  const baseUrl = api.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/models`;
  const startMs = Date.now();

  try {
    const res = await fetchWithTimeout(
      url,
      { method: 'GET', headers: buildHeaders(api, false) },
      options?.timeoutMs || 12000,
      options?.fetchImpl,
    );
    const latencyMs = Math.max(0, Date.now() - startMs);
    const text = typeof res.text === 'function' ? await res.text() : '';

    if (!res.ok) {
      return { ok: false, models: [], latencyMs, message: diagnoseApiError(null, res, text) };
    }

    const parsed = text.trim() ? JSON.parse(text) : {};
    const rawList = Array.isArray(parsed)
      ? parsed
      : isPlainObject(parsed) && Array.isArray(parsed.data)
        ? parsed.data
        : isPlainObject(parsed) && Array.isArray(parsed.models)
          ? parsed.models
          : [];

    const set = new Set();
    for (const item of rawList) {
      if (typeof item === 'string' && item.trim()) {
        set.add(item.trim());
      } else if (isPlainObject(item)) {
        const id =
          (typeof item.id === 'string' && item.id.trim()) ||
          (typeof item.name === 'string' && item.name.trim()) ||
          '';
        if (id) set.add(id);
      }
    }

    const models = Array.from(set).sort((a, b) => a.localeCompare(b));
    if (models.length === 0) {
      return { ok: false, models: [], latencyMs, message: '接口连通成功，但返回的模型列表为空，请手动输入模型名' };
    }

    return {
      ok: true,
      models,
      latencyMs,
      message: `已成功索引到 ${models.length} 个可用模型（耗时 ${latencyMs}ms）`,
    };
  } catch (err) {
    const latencyMs = Math.max(0, Date.now() - startMs);
    return { ok: false, models: [], latencyMs, message: diagnoseApiError(err, null, '') };
  }
}

/**
 * 调用主力 API 执行情绪推理 / 自动调参 / 角色世界书建档（`POST {baseUrl}/chat/completions`）。
 * 支持 json_object 模式不兼容回退与 429/503 单次退避重试。
 *
 * @param {unknown} rawSettings
 * @param {Array<{ role: string, content: string }>} messages
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number, temperature?: number, maxTokens?: number, useJsonMode?: boolean }} [options={}]
 */
export async function callPulseLLM(rawSettings, messages, options = {}) {
  const settings = normalizeSettings(rawSettings);
  const { api } = settings;

  if (!api.baseUrl || !api.model) {
    return {
      ok: false,
      content: '',
      error: '主力 API 尚未配置完整的 Base URL 或模型名称',
    };
  }

  const baseUrl = api.baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;
  const timeoutMs = options?.timeoutMs || api.timeoutMs || 18000;
  const headers = buildHeaders(api, true);

  const sendOnce = async (withJsonFormat) => {
    /** @type {Record<string, any>} */
    const body = {
      model: api.model,
      messages,
      temperature: clamp(options?.temperature, 0, 1.2, 0.2),
    };
    if (typeof options?.maxTokens === 'number' && options.maxTokens > 0) {
      body.max_tokens = Math.round(options.maxTokens);
    }
    if (withJsonFormat) {
      body.response_format = { type: 'json_object' };
    }

    try {
      const res = await fetchWithTimeout(
        url,
        { method: 'POST', headers, body: JSON.stringify(body) },
        timeoutMs,
        options?.fetchImpl,
      );
      const text = typeof res.text === 'function' ? await res.text() : '';
      if (!res.ok) {
        return { ok: false, status: res.status, text, error: diagnoseApiError(null, res, text) };
      }
      const data = text.trim() ? JSON.parse(text) : {};
      const content =
        data?.choices?.[0]?.message?.content ??
        data?.choices?.[0]?.text ??
        '';
      if (typeof content !== 'string' || !content.trim()) {
        return { ok: false, status: res.status, text, error: '接口返回成功但 choices[0].message.content 为空' };
      }
      return { ok: true, status: res.status, content: content.trim(), model: data?.model || api.model };
    } catch (err) {
      return { ok: false, status: 0, text: '', error: diagnoseApiError(err, null, '') };
    }
  };

  const wantJson = options?.useJsonMode !== false;
  let attempt = await sendOnce(wantJson);

  // 若上游模型不支持 response_format: json_object（返回 400/422），自动回退普通文本模式
  if (!attempt.ok && wantJson && (attempt.status === 400 || attempt.status === 422)) {
    attempt = await sendOnce(false);
  }

  // 若遇瞬态 429/502/503/504 且超时充足，短退避重试一次
  if (!attempt.ok && timeoutMs >= 4000 && TRANSIENT_STATUSES.has(attempt.status)) {
    await new Promise((r) => setTimeout(r, 260));
    attempt = await sendOnce(false);
  }

  if (!attempt.ok) {
    return { ok: false, content: '', error: attempt.error };
  }
  return { ok: true, content: attempt.content, model: attempt.model, error: null };
}

/**
 * 一键测试主力 API 连通性。
 * @param {unknown} rawSettings
 * @param {{ fetchImpl?: typeof fetch }} [options={}]
 */
export async function testPulseApiConnection(rawSettings, options = {}) {
  const startMs = Date.now();
  const res = await callPulseLLM(
    rawSettings,
    [
      { role: 'system', content: 'Respond strictly with valid JSON.' },
      { role: 'user', content: 'Return {"ok":true}' },
    ],
    { ...options, maxTokens: 16, timeoutMs: 12000 },
  );
  const latencyMs = Math.max(0, Date.now() - startMs);
  if (!res.ok) {
    return { ok: false, latencyMs, message: res.error || '连接失败' };
  }
  return {
    ok: true,
    latencyMs,
    message: `连接成功（模型 ${res.model}，耗时 ${latencyMs}ms）`,
  };
}
