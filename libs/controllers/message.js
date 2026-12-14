'use strict';

const { any, str, success, message, messageList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-消息管理';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/message/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '发送消息',
        description: '创建消息并按事件类型/channels 扇出到匹配端点；支持 Idempotency-Key 幂等',
        headers: { type: 'object', properties: { 'idempotency-key': { type: 'string', description: '幂等键，12 小时内相同键与内容返回同一结果' } } },
        body: {
          type: 'object',
          additionalProperties: true,
          properties: {
            applicationId: any('应用 ID'),
            uid: str('外部消息 ID'),
            eventId: str('业务事件 ID'),
            type: str('事件类型'),
            channels: { type: 'array', items: { type: 'string' }, description: 'channels' },
            payload: { description: '消息 payload' },
            payloadRetentionPeriod: { type: 'number', description: '保留天数' },
            region: str('区域'),
            metadata: { type: 'object', description: '扩展元数据' }
          },
          required: ['applicationId', 'type']
        },
        response: success('发送成功', { type: 'object', additionalProperties: true, properties: { id: any('消息 ID'), status: str('状态'), endpoints: { type: 'number', description: '匹配端点数' } } })
      }
    },
    async request => {
      const key = request.headers['idempotency-key'] || request.headers['Idempotency-Key'];
      return services.message.create(auth(request), request.body, {
        idempotencyKey: key,
        idempotencyEndpoint: 'message.create'
      });
    }
  );

  fastify.post(
    `${options.prefix}/message/create-batch`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '批量发送消息',
        description: '一次请求创建多条消息',
        body: { type: 'object', properties: { messages: { type: 'array', items: { type: 'object' }, description: '消息列表' } }, required: ['messages'] },
        response: success('发送成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.message.createBatch(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/message/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '消息列表',
        description: '分页查询消息',
        querystring: {
          type: 'object',
          properties: { applicationId: any('应用 ID'), type: str('事件类型'), status: str('状态'), eventId: str('事件 ID'), startTime: str('起始时间'), endTime: str('结束时间'), currentPage: { type: 'number' }, perPage: { type: 'number' } }
        },
        response: success('查询成功', messageList)
      }
    },
    async request => services.message.list(auth(request), request.query)
  );

  fastify.get(
    `${options.prefix}/message/detail`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '消息详情',
        description: '按 id / uid / eventId 查询消息',
        querystring: { type: 'object', properties: { id: any('消息 ID'), uid: str('外部 ID'), eventId: str('事件 ID') } },
        response: success('查询成功', message)
      }
    },
    async request => services.message.detail(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/message/expunge`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '清除单条消息载荷',
        description: '将指定消息的 payload / rawBody 置空（合规清除）',
        body: { type: 'object', properties: { id: any('消息 ID') }, required: ['id'] },
        response: success('清除成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.message.expunge(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/message/expunge-batch`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '批量清除消息载荷',
        description: '按消息 ID 列表清除 payload / rawBody',
        body: { type: 'object', properties: { ids: { type: 'array', items: any('消息 ID') } }, required: ['ids'] },
        response: success('清除成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.message.expungeBatch(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/message/expunge-by-application`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '按应用清除消息载荷',
        description: '清除指定应用下消息的 payload / rawBody，可带时间窗',
        body: {
          type: 'object',
          properties: { applicationId: any('应用 ID'), startTime: str('起始时间'), endTime: str('结束时间') },
          required: ['applicationId']
        },
        response: success('清除成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.message.expungeByApplication(auth(request), request.body)
  );
};
