'use strict';

const crypto = require('node:crypto');
const {
  SECRET_PREFIX,
  SIGNATURE_HEADER,
  ID_HEADER,
  TIMESTAMP_HEADER,
  TIMESTAMP_TOLERANCE,
  SIGNATURE_SCHEME
} = require('../constants');

/**
 * 将 whsec_ 前缀的密钥解码为原始字节。
 * Standard Webhooks 规定密钥内容为 base64，签名时使用解码后的字节。
 */
function decodeSecret(secret) {
  if (typeof secret !== 'string' || !secret) {
    throw new Error('签名密钥不能为空');
  }
  const raw = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  if (!raw) {
    throw new Error('签名密钥不能为空');
  }
  const decoded = Buffer.from(raw, 'base64');
  if (!decoded.length) {
    throw new Error('签名密钥不能为空');
  }
  return decoded;
}

/** 生成标准 Webhooks 签名值（不含 scheme 前缀），返回 base64 字符串 */
function signValue({ id, timestamp, rawBody, secret }) {
  const key = decodeSecret(secret);
  const payload = `${id}.${timestamp}.${rawBody}`;
  return crypto.createHmac('sha256', key).update(payload, 'utf8').digest('base64');
}

/** 生成完整的 webhook-signature 头值，形如 "v1,<base64>" */
function sign({ id, timestamp, rawBody, secret }) {
  return `${SIGNATURE_SCHEME},${signValue({ id, timestamp, rawBody, secret })}`;
}

/** 生成一套完整的签名请求头 */
function signHeaders({ id, timestamp, rawBody, secret }) {
  const ts = timestamp == null ? Math.floor(Date.now() / 1000) : timestamp;
  return {
    [ID_HEADER]: id,
    [TIMESTAMP_HEADER]: String(ts),
    [SIGNATURE_HEADER]: sign({ id, timestamp: ts, rawBody, secret })
  };
}

/** 常量时间字符串比较，避免时序侧信道 */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    // 仍执行一次比较以保持时间相近，然后返回 false
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * 从 header 值中解析出所有候选签名。
 * 形如 "v1,aaa v1,bbb" 或 "v1,aaa"；轮换期会有多个空格分隔的签名。
 */
function parseSignatures(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue) {
    return [];
  }
  return headerValue
    .split(/\s+/)
    .map(item => {
      const idx = item.indexOf(',');
      if (idx === -1) {
        return { scheme: item, value: '' };
      }
      return { scheme: item.slice(0, idx), value: item.slice(idx + 1) };
    })
    .filter(item => item.value);
}

/**
 * 校验入站 webhook 签名。
 * @param {object} params
 * @param {string|Buffer} params.rawBody 原始请求体（必须是未经解析的字节/字符串）
 * @param {object} params.headers 请求头对象（大小写不敏感）
 * @param {string|string[]} params.secrets 一个或多个候选密钥（轮换期多个）
 * @param {number} [params.tolerance] 时间戳容差毫秒，默认 5 分钟
 * @param {boolean} [params.ignoreTimestamp] 跳过时间戳容差校验（仍需合法时间戳，签名仍包含时间戳）
 * @returns {{id: string, timestamp: number}} 校验通过时返回消息 id 与时间戳
 * @throws {Error} 校验失败
 */
function verify({ rawBody, headers, secrets, tolerance = TIMESTAMP_TOLERANCE, ignoreTimestamp = false }) {
  const normalized = {};
  Object.keys(headers || {}).forEach(key => {
    normalized[key.toLowerCase()] = headers[key];
  });

  const id = normalized[ID_HEADER];
  const timestampRaw = normalized[TIMESTAMP_HEADER];
  const signatureHeader = normalized[SIGNATURE_HEADER];

  if (!id || !timestampRaw || !signatureHeader) {
    throw new Error('缺少必需的签名请求头');
  }

  const timestamp = Number(timestampRaw);
  if (!Number.isFinite(timestamp)) {
    throw new Error('webhook-timestamp 不是合法时间戳');
  }

  if (!ignoreTimestamp) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - timestamp) * 1000 > tolerance) {
      throw new Error('webhook-timestamp 超出允许的时间容差');
    }
  }

  const signatures = parseSignatures(signatureHeader);
  if (!signatures.length) {
    throw new Error('webhook-signature 格式非法');
  }

  const raw = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const secretList = Array.isArray(secrets) ? secrets : [secrets];

  for (const signature of signatures) {
    if (signature.scheme !== SIGNATURE_SCHEME) {
      continue;
    }
    for (const secret of secretList) {
      const expected = signValue({ id, timestamp, rawBody: raw, secret });
      if (safeEqual(expected, signature.value)) {
        return { id, timestamp };
      }
    }
  }

  throw new Error('webhook 签名校验失败');
}

/** 生成一个随机 secret（whsec_ 前缀 + base64） */
function generateSecret(bytes = 32) {
  return `${SECRET_PREFIX}${crypto.randomBytes(bytes).toString('base64')}`;
}

module.exports = {
  decodeSecret,
  signValue,
  sign,
  signHeaders,
  verify,
  generateSecret,
  parseSignatures,
  safeEqual
};
