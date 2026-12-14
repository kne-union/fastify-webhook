'use strict';

const { any, str, success, empty } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-Ingest';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  fastify.get(
    `${options.prefix}/ingest/providers`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '支持的 Provider 列表', description: '列出全部可配置的 Ingest Provider 类型' }
    },
    async () => ({ providers: services.ingest.listProviders() })
  );

  fastify.post(
    `${options.prefix}/ingest/source/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建 Ingest Source',
        description: '创建 Source 并生成 ingestUrl 与初始 token',
        body: {
          type: 'object',
          properties: { name: str('名称'), uid: str('外部 ID'), type: str('Provider 类型'), config: { type: 'object' }, destinations: { type: 'array', items: {} }, transformation: { type: 'object' } },
          required: ['name', 'type']
        },
        response: success('创建成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.ingest.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/ingest/source/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Ingest Source',
        description: '更新 Source 配置',
        body: { type: 'object', properties: { id: any('ID'), name: str('名称'), config: { type: 'object' }, destinations: { type: 'array', items: {} }, transformation: { type: 'object' }, status: str('状态') }, required: ['id'] },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.ingest.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/ingest/source/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除 Ingest Source', description: '删除 Source 及全部 token', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.ingest.remove(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/ingest/source/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Ingest Source 列表',
        description: '分页查询 Source',
        querystring: {
          type: 'object',
          properties: {
            name: str('名称关键字'),
            type: str('Provider 类型'),
            currentPage: { type: 'number' },
            perPage: { type: 'number' }
          }
        }
      }
    },
    async request => services.ingest.list(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/ingest/token/rotate`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '轮换 Ingest token',
        description: '旧 token 保留 24 小时，期间双 token 并存',
        body: { type: 'object', properties: { sourceId: any('Source ID') }, required: ['sourceId'] },
        response: success('轮换成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.ingest.rotateToken(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/ingest/token/expire`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '失效 Ingest token',
        description: '使指定版本 token 立即失效',
        body: { type: 'object', properties: { sourceId: any('Source ID'), version: { type: 'number' } }, required: ['sourceId'] },
        response: success('操作成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.ingest.expireToken(auth(request), request.body)
  );

  /** Provider 回调公共入口 */
  fastify.all(
    `${publicPrefix}/ingest/api/v1/source/:sourceId/in/:token/*`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '接收 Provider 回调', description: '校验 Provider 签名后转成标准 Message 进入投递链' }
    },
    async request => {
      const pathSegments = request.params['*'] ? request.params['*'].split('/').filter(Boolean) : [];
      const query = request.query || {};
      return services.ingest.receive(request, request.reply, {
        sourceId: request.params.sourceId,
        token: request.params.token,
        pathSegments,
        query
      });
    }
  );

  fastify.all(
    `${publicPrefix}/ingest/api/v1/source/:sourceId/in/:token`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '接收 Provider 回调（无 trailing path）', description: '无 trailing path 的 Provider 回调入口' }
    },
    async request => {
      return services.ingest.receive(request, request.reply, {
        sourceId: request.params.sourceId,
        token: request.params.token,
        pathSegments: [],
        query: request.query || {}
      });
    }
  );
};
