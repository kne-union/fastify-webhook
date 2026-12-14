'use strict';

const { any, str, success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-App Portal';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');

  fastify.post(
    `${options.prefix}/authentication/app-portal-access`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '生成 Portal magic link',
        description: '生成一次性 magic link，客户无需账号即可管理端点',
        body: {
          type: 'object',
          properties: { applicationId: any('应用 ID'), featureFlags: { type: 'array', items: { type: 'string' } }, sessionId: str('会话 ID'), next: str('落地页'), branding: { type: 'object', description: '白标参数' } },
          required: ['applicationId']
        },
        response: success('生成成功', { type: 'object', properties: { token: str('token'), url: str('magic link'), expiresAt: str('过期时间') } })
      }
    },
    async request => services.appPortal.appPortalAccess(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/authentication/app-portal-expire-all`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '失效 Portal 会话',
        description: '按 sessionId 或应用批量失效会话',
        body: { type: 'object', properties: { sessionId: str('会话 ID'), applicationId: any('应用 ID') } },
        response: success('操作成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.appPortal.expireAll(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/authentication/portal-session`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '校验 Portal 会话', description: '用 magic link token 换取会话上下文', querystring: { type: 'object', properties: { token: { type: 'string', description: 'magic link token' } }, required: ['token'] } }
    },
    async request => services.appPortal.verifySession(request.query.token)
  );
};
