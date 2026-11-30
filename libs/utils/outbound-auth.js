'use strict';

/**
 * 端点出站鉴权：在 Standard Webhooks HMAC 之外附加 Authorization。
 * 当前仅支持 type=kne-oidc（client_credentials → Bearer）。
 *
 * endpoint.options.outboundAuth 示例：
 * {
 *   type: 'kne-oidc',
 *   resource: 'https://app.example.com/api', // 必填，token aud
 *   scope: 'api',                            // 可选
 *   header: 'authorization',                 // 可选
 *   scheme: 'Bearer'                         // 可选
 * }
 */

/** 按 header 名大小写不敏感删除旧 key，再写入规范名，避免 Authorization / authorization 双 key 被 fetch 合并 */
const setHeaderCaseInsensitive = (headers, name, value) => {
  const next = Object.assign({}, headers || {});
  const target = String(name || 'authorization').toLowerCase();
  Object.keys(next).forEach(key => {
    if (String(key).toLowerCase() === target) {
      delete next[key];
    }
  });
  next[target] = value;
  return next;
};

const applyOutboundAuth = async ({ endpoint, headers, resolveAccessToken }) => {
  const auth = endpoint?.options?.outboundAuth;
  if (!auth || !auth.type || auth.type === 'none') {
    return headers;
  }
  if (auth.type !== 'kne-oidc') {
    throw new Error(`不支持的出站鉴权类型: ${auth.type}`);
  }
  if (!auth.resource || typeof auth.resource !== 'string') {
    throw new Error('kne-oidc 出站鉴权需要 options.outboundAuth.resource（资源 audience）');
  }
  if (typeof resolveAccessToken !== 'function') {
    throw new Error('kne-oidc 出站鉴权未配置：请注册 @kne/fastify-oidc（serviceClient）或传入 options.getOutboundAccessToken');
  }
  const token = await resolveAccessToken({
    type: auth.type,
    resource: auth.resource,
    scope: auth.scope,
    endpoint
  });
  if (!token || typeof token !== 'string') {
    throw new Error('kne-oidc 出站鉴权未取得 access_token');
  }
  const scheme = auth.scheme || 'Bearer';
  const headerName = String(auth.header || 'authorization').toLowerCase();
  return setHeaderCaseInsensitive(headers, headerName, `${scheme} ${token}`);
};

/** 校验创建/更新端点时的 outboundAuth 形状（不拉 token） */
const assertOutboundAuthConfig = optionsField => {
  const auth = optionsField?.outboundAuth;
  if (!auth || !auth.type || auth.type === 'none') {
    return;
  }
  if (auth.type !== 'kne-oidc') {
    throw new Error(`不支持的出站鉴权类型: ${auth.type}`);
  }
  if (!auth.resource || typeof auth.resource !== 'string') {
    throw new Error('kne-oidc 出站鉴权需要 options.outboundAuth.resource（资源 audience）');
  }
};

module.exports = { applyOutboundAuth, assertOutboundAuthConfig, setHeaderCaseInsensitive };
