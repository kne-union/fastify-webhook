'use strict';

const { any, str, success, empty } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-运营事件';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/operational-webhook/subscribe`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '订阅运营 webhook',
        description: '订阅 endpoint.disabled / message.attempt.exhausted 等运营事件',
        body: {
          type: 'object',
          properties: {
            url: str('接收 URL'),
            eventTypes: { type: 'array', items: { type: 'string' } },
            secret: str('签名密钥'),
            headers: { type: 'object' },
            status: str('状态')
          },
          required: ['url']
        },
        response: success('订阅成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.operational.subscribe(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/operational-webhook/list`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '运营 webhook 订阅列表', description: '查询当前租户的运营事件订阅' }
    },
    async request => {
      const rows = await services.operational.list(auth(request));
      return { pageData: rows, totalCount: rows.length };
    }
  );

  fastify.get(
    `${options.prefix}/operational-webhook/detail`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '运营 webhook 详情',
        description: '按 ID 查询订阅（密钥脱敏）',
        querystring: { type: 'object', properties: { id: any('订阅 ID') }, required: ['id'] },
        response: success('查询成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.operational.detail(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/operational-webhook/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存运营 webhook',
        description: '更新 URL / 事件 / 状态 / headers',
        body: {
          type: 'object',
          properties: {
            id: any('订阅 ID'),
            url: str('接收 URL'),
            eventTypes: { type: 'array', items: { type: 'string' } },
            status: str('状态'),
            headers: { type: 'object' }
          },
          required: ['id']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.operational.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/operational-webhook/remove`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '删除运营 webhook',
        description: '删除订阅',
        body: { type: 'object', properties: { id: any('订阅 ID') }, required: ['id'] },
        response: empty()
      }
    },
    async request => services.operational.remove(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/operational-webhook/rotate-secret`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '轮换运营 webhook 密钥',
        description: '返回新明文密钥（仅此一次）',
        body: { type: 'object', properties: { id: any('订阅 ID') }, required: ['id'] },
        response: success('轮换成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.operational.rotateSecret(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/operational-webhook/headers/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存运营 webhook headers',
        description: '仅更新出站 headers；默认 merge',
        body: {
          type: 'object',
          properties: {
            id: any('订阅 ID'),
            headers: { type: 'object' },
            mode: { type: 'string', enum: ['merge', 'replace'] }
          },
          required: ['id', 'headers']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.operational.saveHeaders(auth(request), request.body)
  );
};
