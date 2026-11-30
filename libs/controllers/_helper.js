'use strict';

/** 从 request 构造传给 service 的认证上下文，tenantId 只由 getTenantId 注入 */
const auth = (options, request) => {
  const tenantId = options.getTenantId ? options.getTenantId(request) : request.tenantId;
  return {
    tenantId,
    ...(request.tenantUserInfo || {}),
    ...(request.userInfo || {}),
    request
  };
};

const getAuthenticate = (options, scope = 'write') => (options.getAuthenticate ? options.getAuthenticate(scope) : []);

module.exports = { auth, getAuthenticate };
