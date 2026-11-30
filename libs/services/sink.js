'use strict';

const fp = require('fastify-plugin');
const { adapters, formatEvents } = require('../sinks');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, services } = ctx;

  const deliver = async (sink, events) => {
    const adapter = adapters[sink.type];
    if (!adapter) {
      return { success: false, error: `不支持的 Sink 类型: ${sink.type}` };
    }
    const config = sink.config || {};
    let transformedEvents = events;
    if (sink.transformation?.code && services.transform) {
      try {
        const result = await services.transform.run(
          sink.transformation.code,
          {
            config: { format: config.format || 'jsonl', key: config.key },
            data: events.map(item => ({ eventType: item.eventType, payload: item.payload })),
            events: events.map(item => ({ eventType: item.eventType, payload: item.payload }))
          },
          sink.transformation.variables || {}
        );
        if (result?.cancel) {
          return { success: true, canceled: true };
        }
        if (Array.isArray(result?.data)) {
          transformedEvents = result.data.map(item => ({ eventType: item.eventType, payload: item.payload }));
        }
      } catch (error) {
        return { success: false, error: `Sink transformation 失败: ${error.message}` };
      }
    }

    const context = {
      fetch: async (url, init = {}) => {
        const response = await ctx.utils.sendHttp(
          {
            method: init.method || 'POST',
            url,
            headers: init.headers || {},
            body: init.body
          },
          { httpClient: options.httpClient, allowPrivateUrl: options.allowPrivateUrl }
        );
        return {
          ok: response.status >= 200 && response.status < 300,
          status: response.status,
          headers: response.headers,
          text: async () => response.body,
          json: async () => JSON.parse(response.body || '{}')
        };
      },
      log: fastify.log
    };
    try {
      const result = await adapter(context, transformedEvents, config);
      sink.lastProcessedAt = new Date();
      await sink.save();
      return result;
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  fastify[options.name].services.sink = { deliver, adapters, formatEvents };
});
