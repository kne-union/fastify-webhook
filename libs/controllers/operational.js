'use strict';

const fp = require('fastify-plugin');
const { any, str, success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-运营事件';

module.exports = fp(async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.post(`${options.prefix}/operational-webhook/subscribe`, {
    onRequest: w,
    schema: { tags: [TAG], summary: '订阅运营 webhook', description: '订阅 endpoint.disabled / message.attempt.exhausted 等运营事件',
      body: { type: 'object', properties: { url: str('接收 URL'), eventTypes: { type: 'array', items: { type: 'string' } }, secret: str('签名密钥') }, required: ['url'] },
      response: success('订阅成功', { type: 'object', additionalProperties: true }) }
  }, async request => services.operational.subscribe(auth(request), request.body));

  fastify.get(`${options.prefix}/operational-webhook/list`, {
    onRequest: r,
    schema: { tags: [TAG], summary: '运营 webhook 订阅列表', description: '查询当前租户的运营事件订阅' }
  }, async request => ({ list: await services.operational.list(auth(request)) }));
});
