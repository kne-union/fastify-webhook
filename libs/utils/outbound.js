'use strict';

const { DELIVERY_TIMEOUT } = require('../constants');
const { isPrivateUrl } = require('./common');

/**
 * 校验出站 URL：默认禁止私网；投递前（含变换改写后）必须调用。
 * @throws {Error} URL 非法或命中 SSRF 规则
 */
function assertOutboundUrl(url, { allowPrivateUrl = false } = {}) {
  if (!url || typeof url !== 'string') {
    throw new Error('出站 URL 不能为空');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('出站 URL 非法');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('出站 URL 仅支持 http/https');
  }
  if (!allowPrivateUrl && isPrivateUrl(url)) {
    throw new Error('出站 URL 指向私网地址，已被 SSRF 防护拒绝');
  }
  return parsed;
}

/**
 * 统一出站 HTTP。
 * - 默认走全局 fetch，绝不回退到 fastify.inject（inject 只能打本地路由）
 * - 测试可注入 httpClient：优先 request()，其次兼容旧版 inject()
 * @returns {{ status: number, headers: object, body: string }}
 */
async function sendHttp(
  { method = 'POST', url, headers = {}, body, timeout = DELIVERY_TIMEOUT },
  { httpClient, allowPrivateUrl = false, skipUrlCheck = false } = {}
) {
  if (!skipUrlCheck) {
    assertOutboundUrl(url, { allowPrivateUrl });
  }

  if (httpClient) {
    if (typeof httpClient.request === 'function') {
      const response = await httpClient.request({ method, url, headers, body, timeout });
      return normalizeResponse(response);
    }
    if (typeof httpClient.inject === 'function') {
      const response = await httpClient.inject({
        method,
        url,
        headers,
        payload: body
      });
      return normalizeResponse({
        status: response.statusCode ?? response.status,
        headers: response.headers || {},
        body: typeof response.body === 'string' ? response.body : JSON.stringify(response.body || {})
      });
    }
    if (typeof httpClient.fetch === 'function') {
      return fetchOnce(httpClient.fetch, { method, url, headers, body, timeout });
    }
  }

  return fetchOnce(globalThis.fetch, { method, url, headers, body, timeout });
}

async function fetchOnce(fetchImpl, { method, url, headers, body, timeout }) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行时无可用的 fetch，请注入 options.httpClient');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetchImpl(url, {
      method,
      headers,
      body,
      signal: controller.signal
    });
    const text = typeof response.text === 'function' ? await response.text() : String(response.body || '');
    return normalizeResponse({
      status: response.status,
      headers: response.headers || {},
      body: text
    });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeResponse(response) {
  const headers = {};
  const raw = response.headers || {};
  if (typeof raw.forEach === 'function') {
    raw.forEach((value, key) => {
      headers[key] = value;
    });
  } else {
    Object.assign(headers, raw);
  }
  return {
    status: Number(response.status || response.statusCode || 0),
    headers,
    body: response.body == null ? '' : String(response.body)
  };
}

module.exports = {
  assertOutboundUrl,
  sendHttp,
  normalizeResponse
};
