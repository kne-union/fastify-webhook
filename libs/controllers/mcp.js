'use strict';

const { success } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-MCP与AI';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  fastify.post(
    `${publicPrefix}/mcp/events`,
    {
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: 'MCP Events 投递', description: '以标准签名向 AI Agent 订阅者推送事件', body: { type: 'object', properties: { events: { type: 'array', items: { type: 'object' } } }, required: ['events'] } }
    },
    async request => services.mcp.emitEvents(auth(request), request.body.events)
  );

  fastify.get(
    `${options.prefix}/mcp/skills`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: 'Agent Skills 定义', description: '基于事件目录生成 AI Agent 可消费的 skills 描述' }
    },
    async request => services.mcp.getSkills(auth(request))
  );

  fastify.get(
    `${options.prefix}/zapier/definition`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: 'Zapier 集成定义', description: '基于事件 Schema 与示例生成 Zapier 集成定义' }
    },
    async request => {
      const catalog = await services.eventType.getCatalog(auth(request));
      return {
        version: '1.0.0',
        triggers: catalog.map(event => ({
          key: event.name,
          noun: event.name,
          display: { label: event.displayName || event.name, description: event.description || '' },
          sample: event.examples?.[0] || {}
        }))
      };
    }
  );
};
