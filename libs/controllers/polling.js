'use strict';

const { any, str, success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-Polling';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  fastify.post(
    `${options.prefix}/polling-endpoint/credentials`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '生成 Polling 凭证',
        description: '为 Polling 端点生成唯一 URL 与 API Key（仅此一次明文）',
        body: { type: 'object', properties: { endpointId: any('端点 ID') }, required: ['endpointId'] },
        response: success('生成成功', { type: 'object', properties: { url: str('拉取 URL'), apiKey: str('API Key') } })
      }
    },
    async request => services.polling.createCredentials(auth(request), request.body.endpointId)
  );

  // 管理台列表：复用 endpoint.list，固定 kind=polling
  fastify.get(
    `${options.prefix}/polling-endpoint/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Polling 端点列表',
        description: '分页查询 kind=polling 的端点',
        querystring: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '名称关键字' },
            applicationId: any('应用 ID'),
            status: { type: 'string', description: '状态' },
            currentPage: { type: 'number', description: '页码' },
            perPage: { type: 'number', description: '每页条数' }
          }
        }
      }
    },
    async request => services.endpoint.list(auth(request), Object.assign({}, request.query, { kind: 'polling' }))
  );

  fastify.get(
    `${publicPrefix}/polling/:token`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Polling 拉取',
        description: 'consumer 凭 token/apiKey/consumerId 拉取消息',
        querystring: { type: 'object', properties: { consumerId: { type: 'string', description: '稳定 consumer ID' }, batchSize: { type: 'number' } }, required: ['consumerId'] }
      }
    },
    async request => {
      const apiKey = request.headers['x-webhook-api-key'] || request.headers['authorization']?.replace(/^Bearer\s+/i, '');
      return services.polling.consume({
        token: request.params.token,
        apiKey,
        consumerId: request.query.consumerId,
        batchSize: request.query.batchSize
      });
    }
  );

  fastify.post(
    `${publicPrefix}/polling/:token/commit`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '提交 Polling offset',
        description: '确认消费成功并提交 offset',
        body: {
          type: 'object',
          properties: {
            consumerId: { type: 'string' },
            // offset 是雪花 ID，超出 JS 安全整数范围，必须按字符串传，避免精度丢失
            offset: { type: 'string' }
          },
          required: ['consumerId', 'offset']
        }
      }
    },
    async request => {
      const apiKey = request.headers['x-webhook-api-key'] || request.headers['authorization']?.replace(/^Bearer\s+/i, '');
      return services.polling.commit({
        token: request.params.token,
        apiKey,
        consumerId: request.body.consumerId,
        offset: request.body.offset
      });
    }
  );

  fastify.post(
    `${publicPrefix}/polling/:token/seek`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '回退 Polling offset',
        description: '将 consumer offset 回退到指定位置；区间内已 ack 的 attempt 复位为 pending 以便重放',
        body: {
          type: 'object',
          properties: {
            consumerId: { type: 'string' },
            offset: { type: 'string', description: '目标 offset（雪花 ID 字符串）' }
          },
          required: ['consumerId', 'offset']
        }
      }
    },
    async request => {
      const apiKey = request.headers['x-webhook-api-key'] || request.headers['authorization']?.replace(/^Bearer\s+/i, '');
      return services.polling.seek({
        token: request.params.token,
        apiKey,
        consumerId: request.body.consumerId,
        offset: request.body.offset
      });
    }
  );
};
