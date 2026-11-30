'use strict';

const fp = require('fastify-plugin');
const { any, str, success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-Polling';

module.exports = fp(async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  fastify.post(`${options.prefix}/polling-endpoint/credentials`, {
    onRequest: w,
    schema: { tags: [TAG], summary: '生成 Polling 凭证', description: '为 Polling 端点生成唯一 URL 与 API Key（仅此一次明文）',
      body: { type: 'object', properties: { endpointId: any('端点 ID') }, required: ['endpointId'] },
      response: success('生成成功', { type: 'object', properties: { url: str('拉取 URL'), apiKey: str('API Key') } }) }
  }, async request => services.polling.createCredentials(auth(request), request.body.endpointId));

  fastify.get(`${publicPrefix}/polling/:token`, {
    schema: { tags: [TAG], summary: 'Polling 拉取', description: 'consumer 凭 token/apiKey/consumerId 拉取消息',
      querystring: { type: 'object', properties: { consumerId: { type: 'string', description: '稳定 consumer ID' }, batchSize: { type: 'number' } }, required: ['consumerId'] } }
  }, async request => {
    const apiKey = request.headers['x-webhook-api-key'] || request.headers['authorization']?.replace(/^Bearer\s+/i, '');
    return services.polling.consume({
      token: request.params.token,
      apiKey,
      consumerId: request.query.consumerId,
      batchSize: request.query.batchSize
    });
  });

  fastify.post(`${publicPrefix}/polling/:token/commit`, {
    schema: { tags: [TAG], summary: '提交 Polling offset', description: '确认消费成功并提交 offset',
      body: { type: 'object', properties: { consumerId: { type: 'string' }, offset: { type: 'number' } }, required: ['consumerId', 'offset'] } }
  }, async request => {
    const apiKey = request.headers['x-webhook-api-key'] || request.headers['authorization']?.replace(/^Bearer\s+/i, '');
    return services.polling.commit({
      token: request.params.token,
      apiKey,
      consumerId: request.body.consumerId,
      offset: request.body.offset
    });
  });
});
