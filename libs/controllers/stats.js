'use strict';

const { str, any, success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-统计';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const r = buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/stats/overview`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '概览统计',
        description: '按 SQL 聚合窗口内消息/投递的当前状态分布，并汇总端点、应用与待处理项',
        body: {
          type: 'object',
          properties: {
            startTime: str('起始时间'),
            endTime: str('结束时间'),
            applicationId: any('应用 ID'),
            endpointId: any('端点 ID')
          }
        },
        response: success('查询成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stats.overview(auth(request), request.body || {})
  );

  fastify.post(
    `${options.prefix}/stats/endpoint`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '单端点健康度',
        description: '按 endpointId 聚合窗口内投递当前状态与成功率（SQL）',
        body: {
          type: 'object',
          properties: {
            endpointId: any('端点 ID'),
            startTime: str('起始时间'),
            endTime: str('结束时间'),
            applicationId: any('应用 ID')
          },
          required: ['endpointId']
        },
        response: success('查询成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.stats.endpointHealth(auth(request), request.body || {})
  );
};
