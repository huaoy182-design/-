/**
 * @fileoverview PsycheAtlas 单主力 OpenAI 兼容 API 客户端。
 * 支持 `/models` 一键自动索引模型名、`json_object` 不支持自动回退、429/503 自动重试一次与精准中文错误诊断。
 */

import { clamp, isPlainObject, normalizeSettings } from '../core/schema.js';

function cleanBaseUrl(url) {
  return typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
}

function resolveFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') return fetchImpl;
  if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
  return null;
}

function buildHeaders(apiCfg) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (apiCfg.apiKey) headers.Authorization = `Bearer ${apiCfg.apiKey}`;
  if (isPlainObject(apiCfg.extraHeaders)) {
    for (const [k, v] of Object.entries(apiCfg.extraHeaders)) {
      if (k && typeof v === 'string' && v.trim()) headers[k] = v.trim();
    }
  }
  return headers;
}

export async function fetchWithTimeout(url, options, timeoutMs, fetchImpl) {
  const fn = resolveFetch(fetchImpl);
  if (!fn) throw new Error('当前环境缺少原生 fetch 接口');
  const ms = Math.round(clamp(timeoutMs, 1000, 900000, 180000));
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    return await fn(url, { ...options, signal: ctrl ? ctrl.signal : options?.signal });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function diagnoseApiError(err, response, bodyText = '') {
  const snippet = typeof bodyText === 'string' ? bodyText.trim().slice(0, 160) : '';
  if (err) {
    const name = err.name || '';
    const msg = err.message || String(err);
    if (name === 'AbortError' || /abort|timeout/i.test(msg)) {
      return '请求超时（AbortError）：接口响应过慢或网络受阻。';
    }
    if (/failed to fetch|networkerror|load failed|cors/i.test(msg)) {
      return '网络连接失败或浏览器 CORS 跨域拦截（TypeError: Failed to fetch），请检查 Base URL 或中转跨域配置。';
    }
    return `请求异常：${msg}`;
  }
  if (response && typeof response.status === 'number') {
    const st = response.status;
    if (st === 401 || st === 403) return `HTTP ${st}（API Key 无效、权限不足或额度已用尽）${snippet ? `：${snippet}` : ''}`;
    if (st === 404) return `HTTP 404（Base URL 路径错误或模型名不存在，请确认末尾含 /v1）${snippet ? `：${snippet}` : ''}`;
    if (st === 429) return `HTTP 429（请求频率超限或并发限流）${snippet ? `：${snippet}` : ''}`;
    if (st >= 500) return `HTTP ${st}（接口服务端临时故障）${snippet ? `：${snippet}` : ''}`;
    return `HTTP ${st} 请求失败${snippet ? `：${snippet}` : ''}`;
  }
  return '未知网络错误';
}

export async function fetchAvailableModels(rawSettings, options = {}) {
  const settings = normalizeSettings(rawSettings);
  const baseUrl = cleanBaseUrl(settings.api.baseUrl);
  if (!baseUrl) {
    return { ok: false, models: [], message: '请先填写 Base URL（例如 https://api.openai.com/v1）' };
  }
  const url = `${baseUrl}/models`;
  const headers = buildHeaders(settings.api);
  delete headers['Content-Type'];

  try {
    const resp = await fetchWithTimeout(
      url,
      { method: 'GET', headers },
      options.timeoutMs ?? settings.api.timeoutMs,
      options.fetchImpl,
    );
    const text = await resp.text();
    if (!resp.ok) {
      return { ok: false, models: [], message: diagnoseApiError(null, resp, text) };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, models: [], message: '接口返回的 /models 数据不是有效 JSON' };
    }
    const list = Array.isArray(parsed?.data)
      ? parsed.data
      : Array.isArray(parsed?.models)
        ? parsed.models
        : Array.isArray(parsed)
          ? parsed
          : [];
    const ids = Array.from(
      new Set(
        list
          .map((item) => (typeof item === 'string' ? item : item?.id || item?.name || ''))
          .map((s) => String(s).trim())
          .filter(Boolean),
      ),
    ).sort((a, b) => a.localeCompare(b));
    if (ids.length === 0) {
      return { ok: false, models: [], message: '接口返回成功但未包含任何模型 ID，请手动填写模型名' };
    }
    return { ok: true, models: ids, message: `成功索引 ${ids.length} 个可用模型` };
  } catch (err) {
    return { ok: false, models: [], message: diagnoseApiError(err, null, '') };
  }
}

export async function callAtlasLLM(rawSettings, messages, options = {}) {
  const settings = normalizeSettings(rawSettings);
  const baseUrl = cleanBaseUrl(settings.api.baseUrl);
  const model = settings.api.model;
  if (!baseUrl || !model) {
    return { ok: false, content: '', error: '主力 API 未配置 Base URL 或模型名称' };
  }
  const url = `${baseUrl}/chat/completions`;
  const headers = buildHeaders(settings.api);
  const timeoutMs = options.timeoutMs ?? settings.api.timeoutMs;
  const maxTokens = options.maxTokens ?? 1200;

  const sendOnce = async (useJsonMode) => {
    /** @type {Record<string, any>} */
    const body = { model, messages, temperature: 0.2, max_tokens: maxTokens };
    if (useJsonMode) body.response_format = { type: 'json_object' };
    return fetchWithTimeout(url, { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs, options.fetchImpl);
  };

  const initialJsonMode = options.useJsonMode !== false;

  try {
    let resp = await sendOnce(initialJsonMode);
    let bodyText = await resp.text();
    if (initialJsonMode && !resp.ok && (resp.status === 400 || resp.status === 422)) {
      resp = await sendOnce(false);
      bodyText = await resp.text();
    }
    if (!resp.ok && (resp.status === 429 || resp.status === 503)) {
      await new Promise((r) => setTimeout(r, 300));
      resp = await sendOnce(false);
      bodyText = await resp.text();
    }
    if (!resp.ok) {
      return { ok: false, content: '', error: diagnoseApiError(null, resp, bodyText) };
    }
    let data;
    try {
      data = JSON.parse(bodyText);
    } catch {
      return { ok: false, content: '', error: '接口返回了非 JSON 响应体' };
    }
    const rawContent = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? '';
    const content = typeof rawContent === 'string' ? rawContent : '';
    if (!content.trim()) {
      return { ok: false, content: '', error: '接口返回 HTTP 200 但模型未返回有效文本内容' };
    }
    return { ok: true, content, error: null };
  } catch (err) {
    return { ok: false, content: '', error: diagnoseApiError(err, null, '') };
  }
}

export async function testAtlasApiConnection(rawSettings, options = {}) {
  const t0 = Date.now();
  const res = await callAtlasLLM(
    rawSettings,
    [
      { role: 'system', content: '仅输出 JSON: {"ok":true}' },
      { role: 'user', content: 'ping' },
    ],
    { timeoutMs: options.timeoutMs, maxTokens: 32, fetchImpl: options.fetchImpl },
  );
  const latencyMs = Date.now() - t0;
  if (res.ok) {
    return { ok: true, latencyMs, message: `连接成功（耗时 ${latencyMs}ms）` };
  }
  return { ok: false, latencyMs, message: res.error || '测试连接失败' };
}
