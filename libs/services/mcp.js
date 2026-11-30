'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');
const { signHeaders } = require('../utils/signature');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, services, tenantWhere } = ctx;

  /** MCP Events：以标准签名把事件推送给 AI Agent 订阅者 */
  const emitEvents = async (authenticatePayload, events) => {
    const subscriptions = await models.operationalSubscription.findAll({
      where: tenantWhere(authenticatePayload, { status: 'active' }, { includeGlobal: true })
    });
    const results = [];
    for (const event of events) {
      const rawBody = JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/message',
        params: {
          eventType: event.eventType,
          payload: event.payload,
          webhookId: generateId('mcp')
        }
      });
      for (const subscription of subscriptions) {
        const headers = Object.assign(
          { 'content-type': 'application/json' },
          signHeaders({ id: generateId('mcp'), timestamp: Math.floor(Date.now() / 1000), rawBody, secret: subscription.secret })
        );
        try {
          const response = await ctx.utils.sendHttp(
            { method: 'POST', url: subscription.url, headers, body: rawBody },
            { httpClient: options.httpClient, allowPrivateUrl: options.allowPrivateUrl }
          );
          results.push({ eventType: event.eventType, status: response.status });
        } catch (error) {
          results.push({ eventType: event.eventType, error: error.message });
        }
      }
    }
    return { sent: results.length, results };
  };

  /** 生成 Agent Skills 描述（基于事件目录） */
  const getSkills = async (authenticatePayload) => {
    const catalog = await services.eventType.getCatalog(authenticatePayload);
    return {
      skills: catalog.map(event => ({
        name: event.name,
        description: event.description || event.displayName || event.name,
        schema: event.schema,
        examples: event.examples
      }))
    };
  };

  fastify[options.name].services.mcp = { emitEvents, getSkills };
});
