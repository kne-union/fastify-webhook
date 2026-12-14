'use strict';

const { str, success } = require('../schema/response');

const TAG = 'Webhook-调试器';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  fastify.post(
    `${publicPrefix}/play/token/generate`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '生成调试 token', description: '生成一个调试 URL token' }
    },
    async () => services.play.generate()
  );

  fastify.post(
    `${publicPrefix}/play/configure`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '配置调试行为',
        description: '设置强制状态码、随机失败率、回显与签名密钥',
        body: { type: 'object', properties: { token: str('token'), forceStatusCode: { type: 'number' }, randomFailureRate: { type: 'number' }, echoBody: { type: 'boolean' }, signingSecret: str('签名密钥') }, required: ['token'] }
      }
    },
    async request => services.play.configure(request.body.token, request.body)
  );

  fastify.all(
    `${publicPrefix}/play/in/:token`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '调试接收端', description: '接收任意请求，按配置返回状态码并记录历史' }
    },
    async (request, reply) => services.play.inbound(request.params.token, request, reply)
  );

  fastify.get(
    `${publicPrefix}/play/history/:token`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '查询调试历史', description: '按 iterator 分页查询接收到的请求历史', querystring: { type: 'object', properties: { iterator: { type: 'number' }, limit: { type: 'number' } } } }
    },
    async request => services.play.history(request.params.token, request.query)
  );

  fastify.delete(
    `${publicPrefix}/play/history/:token`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '清空调试历史', description: '清空指定 token 的请求历史' }
    },
    async request => services.play.clearHistory(request.params.token)
  );
};
