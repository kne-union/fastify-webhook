'use strict';

const { any, str, success, attempt, attemptList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-投递记录';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.get(
    `${options.prefix}/attempt/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '投递记录列表',
        description: '分页查询投递尝试记录',
        querystring: {
          type: 'object',
          properties: {
            messageId: any('消息 ID'),
            endpointId: any('端点 ID'),
            status: str('状态'),
            retryCount: { type: 'number' },
            startTime: str('起始时间'),
            endTime: str('结束时间'),
            currentPage: { type: 'number' },
            perPage: { type: 'number' }
          }
        },
        response: success('查询成功', attemptList)
      }
    },
    async request => services.attempt.list(auth(request), request.query)
  );

  fastify.get(
    `${options.prefix}/attempt/detail`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '投递记录详情', description: '按 ID 查询单次投递记录', querystring: { type: 'object', properties: { id: any('记录 ID') }, required: ['id'] }, response: success('查询成功', attempt) }
    },
    async request => services.attempt.detail(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/attempt/resend`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '单条重放',
        description: '重放一条投递记录，沿用原 webhook-id',
        body: { type: 'object', properties: { id: any('记录 ID') }, required: ['id'] },
        response: success('重放成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.attempt.resend(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/attempt/recover-failed`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '批量恢复失败',
        description: '按时间与应用恢复所有失败消息',
        body: { type: 'object', properties: { startTime: str('起始时间'), applicationId: any('应用 ID') } },
        response: success('恢复成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.attempt.recoverFailed(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/attempt/replay-missing`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '补发未投递消息',
        description: '补发从未投递到任何端点的消息（候选含 success / aborted）',
        body: { type: 'object', properties: { startTime: str('起始时间'), applicationId: any('应用 ID') } },
        response: success('补发成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.attempt.replayMissing(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/attempt/bulk-replay`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '按消息 ID 批量补发',
        description: '精确按 msgIds 补发；可选 endpointId 限定端点',
        body: {
          type: 'object',
          properties: {
            msgIds: { type: 'array', items: any('消息 ID') },
            endpointId: any('端点 ID')
          },
          required: ['msgIds']
        },
        response: success('补发成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.attempt.bulkReplay(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/attempt/clear-response-body`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '清除投递响应体',
        description: '合规清除 responseBody；按 ids / messageId / applicationId+时间窗',
        body: {
          type: 'object',
          properties: {
            ids: { type: 'array', items: any('投递 ID') },
            messageId: any('消息 ID'),
            applicationId: any('应用 ID'),
            startTime: str('起始时间'),
            endTime: str('结束时间')
          }
        },
        response: success('清除成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.attempt.clearResponseBody(auth(request), request.body)
  );
};
