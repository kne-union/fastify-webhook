'use strict';

const { any, success, empty, application, applicationList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-应用管理';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const getAuthenticate = () => buildAuthenticate(options, 'write');
  const getReadAuthenticate = () => buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/application/create`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建应用',
        description: '创建一个 Webhook 消费者应用，可用 uid 直接映射业务客户 ID',
        body: {
          type: 'object',
          additionalProperties: true,
          properties: {
            name: { type: 'string', description: '应用名称' },
            uid: { type: 'string', description: '外部消费者 ID' },
            description: { type: 'string', description: '描述' },
            throttleRate: { type: 'number', description: '应用级限流 messages/sec' },
            region: { type: 'string', description: '数据驻留区域' },
            environmentId: any('所属环境 ID'),
            metadata: { type: 'object', description: '扩展元数据' }
          },
          required: ['name']
        },
        response: success('创建成功', application)
      }
    },
    async request => services.application.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/application/save`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存应用',
        description: '更新应用配置，白名单字段之外的属性不会被修改',
        body: {
          type: 'object',
          additionalProperties: true,
          properties: {
            id: any('应用 ID'),
            name: { type: 'string' },
            description: { type: 'string' },
            throttleRate: { type: 'number' },
            status: { type: 'string' },
            region: { type: 'string' },
            environmentId: any('所属环境 ID'),
            metadata: { type: 'object' }
          },
          required: ['id']
        },
        response: success('保存成功', application)
      }
    },
    async request => services.application.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/application/remove`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '删除应用',
        description: '删除应用及其下所有端点',
        body: { type: 'object', properties: { id: any('应用 ID') }, required: ['id'] },
        response: empty()
      }
    },
    async request => services.application.remove(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/application/list`,
    {
      onRequest: getReadAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '应用列表',
        description: '分页查询应用，支持名称模糊搜索与状态过滤',
        querystring: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '名称关键字' },
            uid: { type: 'string', description: '外部 ID' },
            status: { type: 'string', description: '状态' },
            environmentId: any('所属环境 ID'),
            region: { type: 'string', description: '数据驻留区域' },
            currentPage: { type: 'number', description: '页码' },
            perPage: { type: 'number', description: '每页条数' }
          }
        },
        response: success('查询成功', applicationList)
      }
    },
    async request => services.application.list(auth(request), request.query)
  );

  fastify.get(
    `${options.prefix}/application/detail`,
    {
      onRequest: getReadAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '应用详情',
        description: '按 id 或 uid 查询单个应用',
        querystring: { type: 'object', properties: { id: any('应用 ID'), uid: { type: 'string', description: '外部 ID' } } },
        response: success('查询成功', application)
      }
    },
    async request => services.application.detail(auth(request), request.query)
  );
};
