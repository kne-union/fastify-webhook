'use strict';

const { any, str, success, empty } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-Stream与Sink';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/stream/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建 Stream',
        description: '创建事件流',
        body: { type: 'object', properties: { name: str('名称'), uid: str('外部 ID'), description: str('描述') }, required: ['name'] },
        response: success('创建成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.createStream(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/stream/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Stream',
        description: '更新 Stream 配置',
        body: { type: 'object', properties: { id: any('ID'), name: str('名称'), description: str('描述'), status: str('状态') }, required: ['id'] },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.saveStream(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/stream/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除 Stream', description: '删除 Stream 及其 Sink 与事件', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.stream.removeStream(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/stream/list`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: 'Stream 列表', description: '分页查询 Stream', querystring: { type: 'object', properties: { currentPage: { type: 'number' }, perPage: { type: 'number' } } } }
    },
    async request => services.stream.listStreams(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/sink/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建 Sink',
        description: '创建目标 Sink（S3/SQS/Snowflake/BigQuery/RabbitMQ/Datadog/ClickHouse/EventBridge/Azure Blob/GCS）',
        body: {
          type: 'object',
          properties: {
            type: str('Sink 类型'),
            uid: str('外部 ID'),
            config: { type: 'object' },
            batchSize: { type: 'number' },
            maxWaitSecs: { type: 'number' },
            eventTypes: { type: 'array', items: { type: 'string' } },
            metadata: { type: 'object' },
            transformation: { type: 'object' }
          },
          required: ['type']
        },
        response: success('创建成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.createSink(auth(request), request.params.streamId, request.body)
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/sink/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Sink',
        description: '更新 Sink 配置',
        body: {
          type: 'object',
          properties: { id: any('ID'), config: { type: 'object' }, batchSize: { type: 'number' }, maxWaitSecs: { type: 'number' }, eventTypes: { type: 'array', items: { type: 'string' } }, status: str('状态') },
          required: ['id']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.saveSink(auth(request), Object.assign({}, request.body, { streamId: request.params.streamId }))
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/sink/headers/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Sink 请求头',
        description: '仅更新 config.headers；默认 merge',
        params: { type: 'object', properties: { streamId: any('Stream ID') } },
        body: {
          type: 'object',
          properties: {
            id: any('Sink ID'),
            headers: { type: 'object' },
            mode: { type: 'string', enum: ['merge', 'replace'] }
          },
          required: ['id', 'headers']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.saveSinkHeaders(auth(request), Object.assign({}, request.body, { streamId: request.params.streamId }))
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/sink/transformation/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Sink 变换',
        description: '仅更新 transformation',
        params: { type: 'object', properties: { streamId: any('Stream ID') } },
        body: {
          type: 'object',
          properties: {
            id: any('Sink ID'),
            transformation: { type: 'object', nullable: true }
          },
          required: ['id']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.saveSinkTransformation(auth(request), Object.assign({}, request.body, { streamId: request.params.streamId }))
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/sink/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除 Sink', description: '删除 Sink', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.stream.removeSink(auth(request), Object.assign({}, request.body, { streamId: request.params.streamId }))
  );

  fastify.get(
    `${options.prefix}/stream/:streamId/sink/list`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: 'Sink 列表', description: '查询 Stream 下的 Sink（含完整 config / transformation）', params: { type: 'object', properties: { streamId: any('Stream ID') } } }
    },
    async request => {
      const rows = await services.stream.listSinks(auth(request), request.params);
      return { pageData: rows, totalCount: rows.length };
    }
  );

  fastify.get(
    `${options.prefix}/stream/:streamId/sink/detail`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Sink 详情',
        description: '按 ID 查询 Sink（含完整 config / transformation）',
        params: { type: 'object', properties: { streamId: any('Stream ID') } },
        querystring: { type: 'object', properties: { id: any('Sink ID') }, required: ['id'] },
        response: success('查询成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.getSink(auth(request), Object.assign({}, request.query, { streamId: request.params.streamId }))
  );

  fastify.post(
    `${options.prefix}/stream/:streamId/events`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '写入 Stream 事件',
        description: '批量写入事件并按 Sink 配置分发',
        params: { type: 'object', properties: { streamId: any('Stream ID') } },
        body: { type: 'object', properties: { events: { type: 'array', items: { type: 'object' }, description: '事件列表' } }, required: ['events'] },
        response: success('写入成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stream.publishEvents(auth(request), request.params.streamId, request.body.events)
  );
};
