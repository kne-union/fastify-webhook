'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');
const { signHeaders } = require('../utils/signature');
const { OPERATIONAL_EVENTS } = require('../constants');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, tenantWhere } = ctx;

  /** 向租户订阅的运营 webhook 发送事件（复用标准出站签名） */
  const emit = async (authenticatePayload, event, payload) => {
    if (!OPERATIONAL_EVENTS.includes(event)) {
      return { skipped: true, reason: 'unknown event' };
    }
    // 租户订阅优先，同时包含全局订阅；在 JS 层过滤事件类型，兼容各数据库方言
    const allSubscriptions = await models.operationalSubscription.findAll({
      where: tenantWhere(authenticatePayload, { status: 'active' }, { includeGlobal: true })
    });
    const subscriptions = allSubscriptions.filter(item => {
      const eventTypes = item.eventTypes || [];
      return eventTypes.length === 0 || eventTypes.includes(event);
    });
    if (!subscriptions.length) {
      return { skipped: true, reason: 'no subscription' };
    }

    const rawBody = JSON.stringify({ event, payload, webhookId: generateId('evt') });
    const results = [];
    for (const subscription of subscriptions) {
      const headers = Object.assign(
        { 'content-type': 'application/json' },
        signHeaders({ id: generateId('evt'), timestamp: Math.floor(Date.now() / 1000), rawBody, secret: subscription.secret })
      );
      try {
        const response = await utils.sendHttp(
          { method: 'POST', url: subscription.url, headers, body: rawBody },
          { httpClient: options.httpClient, allowPrivateUrl: options.allowPrivateUrl }
        );
        results.push({ url: subscription.url, status: response.status });
      } catch (error) {
        results.push({ url: subscription.url, error: error.message });
      }
    }
    return { sent: results.length, results };
  };

  const subscribe = async (authenticatePayload, data) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.url) {
      throw new Error('运营 webhook URL 不能为空');
    }
    utils.assertOutboundUrl(data.url, { allowPrivateUrl: options.allowPrivateUrl });
    return models.operationalSubscription.create({
      tenantId,
      url: data.url,
      eventTypes: data.eventTypes || [],
      secret: data.secret || require('../utils/signature').generateSecret()
    });
  };

  const list = async (authenticatePayload) => {
    return models.operationalSubscription.findAll({
      where: tenantWhere(authenticatePayload, {}, { includeGlobal: true })
    });
  };

  fastify[options.name].services.operational = { emit, subscribe, list };
});
