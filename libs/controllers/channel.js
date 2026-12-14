'use strict';

const { any, success, empty, channel, channelList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-Channel';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const getAuthenticate = () => buildAuthenticate(options, 'write');
  const getReadAuthenticate = () => buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/channel/create`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建 Channel',
        description: '在指定应用下创建 Channel；名称大小写敏感，同应用下不可重名',
        body: {
          type: 'object',
          additionalProperties: true,
          properties: {
            applicationId: any('所属应用 ID'),
            name: { type: 'string', description: 'Channel 名称' },
            description: { type: 'string', description: '描述' }
          },
          required: ['applicationId', 'name']
        },
        response: success('创建成功', channel)
      }
    },
    async request => services.channel.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/channel/save`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存 Channel',
        description: '更新 Channel 名称或描述；不可改 applicationId',
        body: {
          type: 'object',
          additionalProperties: true,
          properties: {
            id: any('Channel ID'),
            name: { type: 'string' },
            description: { type: 'string' }
          },
          required: ['id']
        },
        response: success('保存成功', channel)
      }
    },
    async request => services.channel.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/channel/remove`,
    {
      onRequest: getAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '删除 Channel',
        body: { type: 'object', properties: { id: any('Channel ID') }, required: ['id'] },
        response: empty()
      }
    },
    async request => services.channel.remove(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/channel/list`,
    {
      onRequest: getReadAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Channel 列表',
        description: '分页查询 Channel，支持按应用与名称过滤',
        querystring: {
          type: 'object',
          properties: {
            applicationId: any('所属应用 ID'),
            name: { type: 'string', description: '名称关键字' },
            currentPage: { type: 'number', description: '页码' },
            perPage: { type: 'number', description: '每页条数' }
          }
        },
        response: success('查询成功', channelList)
      }
    },
    async request => services.channel.list(auth(request), request.query)
  );

  fastify.get(
    `${options.prefix}/channel/detail`,
    {
      onRequest: getReadAuthenticate(),
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: 'Channel 详情',
        querystring: { type: 'object', properties: { id: any('Channel ID') }, required: ['id'] },
        response: success('查询成功', channel)
      }
    },
    async request => services.channel.detail(auth(request), request.query)
  );
};
