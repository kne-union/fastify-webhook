'use strict';

const crypto = require('node:crypto');
const { RETRY_SCHEDULE, MAX_RETRY_AFTER, GLOBAL_TENANT_ID } = require('../constants');

/** 生成带前缀的唯一 ID，形如 msg_01HXYZ... */
function generateId(prefix) {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(8).toString('hex');
  return `${prefix}_${ts}${rand}`;
}

/** 生成随机 token（用于 magic link / ingest / polling api key） */
function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** 对 token 做哈希，数据库中只存哈希 */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * 计算第 retryCount 次失败后的下次重试时间。
 * retryCount 从 0 开始（第 0 次失败 -> 索引 0 的立即重试）。
 */
function nextRetryDelay(retryCount) {
  const index = Math.min(retryCount, RETRY_SCHEDULE.length - 1);
  return RETRY_SCHEDULE[index];
}

/** 最大重试次数（retry 计划长度，含首次立即重试） */
const MAX_RETRY_COUNT = RETRY_SCHEDULE.length;

/**
 * 解析 Retry-After 头，支持秒数、RFC 2822、RFC 3339。
 * 返回毫秒数，超出上限按上限截断，非法返回 null。
 */
function parseRetryAfter(value) {
  if (value == null || value === '') {
    return null;
  }
  const str = String(value).trim();
  if (/^\d+$/.test(str)) {
    return Math.min(Number(str) * 1000, MAX_RETRY_AFTER);
  }
  const ms = Date.parse(str);
  if (!Number.isNaN(ms)) {
    const delay = ms - Date.now();
    if (delay <= 0) {
      return 0;
    }
    return Math.min(delay, MAX_RETRY_AFTER);
  }
  return null;
}

/** 判断响应头要求的投递控制动作 */
function parseDeliveryControl(headers) {
  const normalized = {};
  Object.keys(headers || {}).forEach(key => {
    normalized[key.toLowerCase()] = headers[key];
  });
  const value = String(normalized['webhook-delivery'] || '').toLowerCase();
  if (value.includes('abort-message')) {
    return 'abort-message';
  }
  if (value.includes('disable')) {
    return 'disable';
  }
  return null;
}

/** 判断状态码是否表示投递成功：仅 2xx，且 3xx 也视为失败 */
function isSuccessStatus(statusCode) {
  return Number(statusCode) >= 200 && Number(statusCode) < 300;
}

/** 判断 URL 是否指向内网/私网/环回/链路本地/云元数据，用于 SSRF 防护 */
function isPrivateUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return true;
  }
  const host = (parsed.hostname || '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === 'metadata.google.internal') {
    return true;
  }
  // IPv4 私网段
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) {
      return true;
    }
    return false;
  }
  // IPv6 环回 / 唯一本地 / 链路本地
  if (host.includes(':') || host.startsWith('[')) {
    const bare = host.replace(/^\[|\]$/g, '');
    if (bare === '::1' || bare === '::' || /^f[cd]/i.test(bare) || /^fe[89ab]/i.test(bare)) {
      return true;
    }
  }
  return false;
}

/** 从 tenant payload 中提取租户 id；缺省返回空串，表示全局作用域 */
function resolveTenantId(authenticatePayload) {
  if (!authenticatePayload) {
    return GLOBAL_TENANT_ID;
  }
  const tenantId = authenticatePayload.tenantId ?? authenticatePayload.tenant?.id ?? authenticatePayload.tenant_id;
  return tenantId == null || tenantId === '' ? GLOBAL_TENANT_ID : String(tenantId);
}

/** 判断两条 channels 是否有交集（大小写敏感） */
function channelsIntersect(endpointChannels, messageChannels) {
  if (!Array.isArray(messageChannels) || messageChannels.length === 0) {
    return false;
  }
  if (!Array.isArray(endpointChannels) || endpointChannels.length === 0) {
    return false;
  }
  const set = new Set(messageChannels.map(String));
  return endpointChannels.some(item => set.has(String(item)));
}

/** 判断端点是否匹配消息的事件类型与 channels */
function endpointMatches(endpoint, message) {
  const eventTypes = Array.isArray(endpoint.eventTypes) ? endpoint.eventTypes : [];
  if (eventTypes.length > 0 && !eventTypes.includes(message.type)) {
    return false;
  }
  const epChannels = Array.isArray(endpoint.channels) ? endpoint.channels : [];
  const msgChannels = Array.isArray(message.channels) ? message.channels : [];
  // 规则 1：端点无 channels，接收全部消息
  if (epChannels.length === 0) {
    return true;
  }
  // 规则 2：双方都有 channels，有交集才投递
  // 规则 3：端点有 channels、消息无 channels，不投递
  return channelsIntersect(epChannels, msgChannels);
}

/** 计算平滑限流的下一个可执行时间（token bucket 简化版） */
function nextThrottleTime(ratePerSecond, recentCount, windowMs = 1000) {
  if (!ratePerSecond || ratePerSecond <= 0) {
    return 0;
  }
  if (recentCount < ratePerSecond) {
    return 0;
  }
  return Math.ceil((windowMs / ratePerSecond) * (recentCount - ratePerSecond + 1));
}

/** 从请求头中规范化取值（大小写不敏感） */
function getHeader(headers, name) {
  const target = name.toLowerCase();
  const key = Object.keys(headers || {}).find(k => k.toLowerCase() === target);
  return key ? headers[key] : undefined;
}

const SENSITIVE_HEADER_NAME = /^(authorization|proxy-authorization|x-api-key|x-webhook-api-key)$/i;

/** 落库 / 对外展示前脱敏鉴权头；出站发送仍用内存里的明文 headers */
function redactSensitiveHeaders(headers) {
  if (!headers || typeof headers !== 'object') {
    return headers;
  }
  const next = {};
  Object.keys(headers).forEach(key => {
    const value = headers[key];
    const text = value == null ? '' : String(value);
    if (SENSITIVE_HEADER_NAME.test(key) || /^bearer\s+\S+/i.test(text)) {
      const scheme = text.match(/^(\S+)\s+\S+/);
      next[key] = scheme ? `${scheme[1]} ***` : '***';
      return;
    }
    next[key] = value;
  });
  return next;
}

module.exports = {
  generateId,
  generateToken,
  hashToken,
  nextRetryDelay,
  MAX_RETRY_COUNT,
  parseRetryAfter,
  parseDeliveryControl,
  isSuccessStatus,
  isPrivateUrl,
  resolveTenantId,
  channelsIntersect,
  endpointMatches,
  nextThrottleTime,
  getHeader,
  redactSensitiveHeaders
};
