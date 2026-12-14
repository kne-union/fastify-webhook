'use strict';

const { any, str, success, empty, eventType, eventTypeList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-事件类型';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  const props = {
    name: str('事件类型名'),
    displayName: str('展示名称'),
    description: str('描述'),
    descriptionTranslations: { type: 'object', description: '多语言描述' },
    schema: { type: 'object', description: 'JSON Schema Draft 7' },
    examples: { type: 'array', items: {}, description: '示例 payload' },
    featureFlags: { type: 'array', items: { type: 'string' }, description: 'feature flags' },
    groupName: str('分组'),
    status: str('状态')
  };

  fastify.post(
    `${options.prefix}/event-type/create`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '创建事件类型', description: '定义事件类型及其 Schema 与示例', body: { type: 'object', properties: props, required: ['name'] }, response: success('创建成功', eventType) }
    },
    async request => services.eventType.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/event-type/save`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '保存事件类型', description: '更新事件类型定义', body: { type: 'object', properties: { id: any('ID'), ...props }, required: ['id'] }, response: success('保存成功', eventType) }
    },
    async request => services.eventType.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/event-type/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除事件类型', description: '删除事件类型定义', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.eventType.remove(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/event-type/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '事件类型列表',
        description: '分页查询事件类型',
        querystring: { type: 'object', properties: { name: str('名称'), status: str('状态'), currentPage: { type: 'number' }, perPage: { type: 'number' } } },
        response: success('查询成功', eventTypeList)
      }
    },
    async request => services.eventType.list(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/event-type/copy`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '复制事件类型到当前租户',
        description: '把全局事件目录复制到当前租户作用域后定制',
        body: { type: 'object', properties: { id: any('事件类型 ID') }, required: ['id'] },
        response: success('复制成功', eventType)
      }
    },
    async request => services.eventType.copyToTenant(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/event-type/schema`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '获取事件 Schema',
        description: '按名称获取单个事件类型的 Schema 与示例',
        querystring: { type: 'object', properties: { name: { type: 'string', description: '事件类型名' } }, required: ['name'] },
        response: success('查询成功', eventType)
      }
    },
    async request => {
      const result = await services.eventType.list(auth(request), { name: request.query.name, perPage: 1 });
      return result.pageData[0] || {};
    }
  );

  fastify.get(
    `${options.prefix}/event-type/catalog`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '公开事件目录',
        description: '公开可访问的事件目录，按 featureFlags 过滤可见事件',
        querystring: { type: 'object', properties: { lang: str('语言'), featureFlags: { type: 'array', items: { type: 'string' } } } },
        response: success('查询成功', { type: 'array', items: {} })
      }
    },
    async request => services.eventType.getCatalog(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/event-type/import-openapi`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '导入 OpenAPI',
        description: '从 OpenAPI 3.1 文档的 webhooks / x-webhooks 段导入事件类型',
        body: { type: 'object', properties: { document: { type: 'object', description: 'OpenAPI 文档对象' } }, required: ['document'] },
        response: success('导入成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.eventType.importOpenApi(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/event-type/generate-sdk`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '生成类型化客户端',
        description: '基于事件 Schema 生成 TypeScript 类型定义代码',
        body: { type: 'object', properties: { lang: str('语言') } },
        response: success('生成成功', { type: 'object', properties: { typescript: str('TS 类型定义') } })
      }
    },
    async request => services.eventType.generateTypes(auth(request), request.body)
  );
};
