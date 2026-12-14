'use strict';

const { any, str, success, empty, endpoint, endpointList } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-端点管理';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  const bodyProps = {
    applicationId: any('应用 ID'),
    uid: str('外部端点 ID'),
    name: str('端点名称'),
    url: str('接收 URL'),
    direction: str('方向：inbound / outbound'),
    kind: str('形态：http / fifo / polling / sink'),
    eventTypes: { type: 'array', items: { type: 'string' }, description: '订阅事件类型' },
    channels: { type: 'array', items: { type: 'string' }, description: '订阅 channels' },
    headers: { type: 'object', description: '自定义请求头' },
    throttleRate: { type: 'number', description: '端点级限流' },
    rate: { type: 'number', description: 'FIFO 批量大小' },
    expireAt: str('过期时间'),
    options: { type: 'object', description: '扩展配置' },
    description: str('描述'),
    metadata: { type: 'object', description: '扩展元数据' }
  };

  fastify.post(
    `${options.prefix}/endpoint/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建端点',
        description: '创建接收端点，自动生成签名密钥；密钥仅创建时明文返回',
        body: { type: 'object', additionalProperties: true, properties: bodyProps, required: ['applicationId'] },
        response: success('创建成功', endpoint)
      }
    },
    async request => services.endpoint.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/endpoint/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存端点',
        description: '更新端点配置，白名单之外的字段不修改',
        body: { type: 'object', additionalProperties: true, properties: { id: any('端点 ID'), ...bodyProps }, required: ['id'] },
        response: success('保存成功', endpoint)
      }
    },
    async request => services.endpoint.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/endpoint/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除端点', description: '删除端点及其变换脚本与 Polling 凭证', body: { type: 'object', properties: { id: any('端点 ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.endpoint.remove(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/endpoint/set-status`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '设置端点状态',
        description: '启用/禁用/暂停端点，启用时重置失败统计',
        body: { type: 'object', properties: { id: any('端点 ID'), status: { type: 'string', enum: ['active', 'disabled', 'paused'] }, reason: str('禁用原因') }, required: ['id', 'status'] },
        response: success('操作成功', endpoint)
      }
    },
    async request => services.endpoint.setStatus(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/endpoint/rotate-secret`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '轮换签名密钥',
        description: '轮换端点签名密钥，返回新的明文密钥（仅此一次）',
        body: { type: 'object', properties: { id: any('端点 ID') }, required: ['id'] },
        response: success('轮换成功', { type: 'object', properties: { secret: str('新签名密钥') } })
      }
    },
    async request => services.endpoint.rotateSecret(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/endpoint/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '端点列表',
        description: '分页查询端点，支持按应用/状态/形态过滤',
        querystring: { type: 'object', properties: { applicationId: any('应用 ID'), status: str('状态'), kind: str('形态'), direction: str('方向'), name: str('名称'), currentPage: { type: 'number' }, perPage: { type: 'number' } } },
        response: success('查询成功', endpointList)
      }
    },
    async request => services.endpoint.list(auth(request), request.query)
  );

  fastify.get(
    `${options.prefix}/endpoint/detail`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '端点详情', description: '按 id 或 uid 查询端点', querystring: { type: 'object', properties: { id: any('端点 ID'), uid: str('外部 ID') } }, response: success('查询成功', endpoint) }
    },
    async request => services.endpoint.detail(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/endpoint/headers/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '保存端点请求头',
        description: '仅更新 headers；默认 merge，可传 mode=replace',
        body: {
          type: 'object',
          properties: {
            id: any('端点 ID'),
            headers: { type: 'object', description: '请求头' },
            mode: { type: 'string', enum: ['merge', 'replace'], description: '合并或替换' }
          },
          required: ['id', 'headers']
        },
        response: success('保存成功', endpoint)
      }
    },
    async request => services.endpoint.saveHeaders(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/endpoint/test`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '发送测试事件',
        description: '向指定端点发送一条测试消息',
        body: { type: 'object', properties: { applicationId: any('应用 ID'), eventType: str('事件类型'), payload: { type: 'object', description: '测试 payload' } }, required: ['applicationId'] },
        response: success('发送成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => {
      const { applicationId, eventType = 'test.event', payload = {} } = request.body;
      return services.message.create(auth(request), { applicationId, type: eventType, payload }, { source: 'test' });
    }
  );
};
