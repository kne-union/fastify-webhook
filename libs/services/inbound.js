'use strict';

const fp = require('fastify-plugin');
const { verify } = require('../utils/signature');
const { ID_HEADER } = require('../constants');
const { getHeader } = require('../utils/common');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, services, pageParams } = ctx;

  /**
   * 处理入站 webhook：验签 -> 去重 -> 记录 -> 调用业务 handler。
   * 业务 handler 通过 options.onInbound(request, context) 注入。
   */
  const receive = async (request, reply, pathToken) => {
    const endpoints = await models.endpoint.findAll({
      where: {
        uid: pathToken,
        direction: 'inbound',
        status: 'active'
      }
    });
    if (!endpoints.length) {
      // 也尝试把 pathToken 当作 endpoint id
      const byId = await models.endpoint.findByPk(pathToken);
      if (byId && byId.direction === 'inbound' && byId.status === 'active') {
        endpoints.push(byId);
      }
    }
    if (!endpoints.length) {
      const error = new Error('未找到匹配的入站端点');
      error.statusCode = 404;
      throw error;
    }

    const endpoint = endpoints[0];
    const tenantId = endpoint.tenantId;
    const rawBody = typeof request.rawBody === 'string' || Buffer.isBuffer(request.rawBody)
      ? request.rawBody
      : (request.body ? JSON.stringify(request.body) : '');

    let verified;
    try {
      const secrets = [endpoint.secret, ...(endpoint.options?.previousSecrets || [])].filter(Boolean);
      verified = verify({ rawBody, headers: request.headers, secrets, tolerance: options.timestampTolerance });
    } catch (error) {
      const err = new Error(`入站签名校验失败: ${error.message}`);
      err.statusCode = 401;
      throw err;
    }

    const webhookId = verified.id || getHeader(request.headers, ID_HEADER);
    // 去重：webhook-id + source 唯一
    const existing = await models.inbox.findOne({ where: { tenantId, webhookId, source: 'inbound' } });
    if (existing) {
      return { duplicate: true, id: existing.id, webhookId };
    }

    const inboxRecord = await models.inbox.create({
      tenantId,
      webhookId,
      source: 'inbound',
      type: getHeader(request.headers, 'webhook-event-type') || endpoint.options?.defaultEventType || 'inbound.event',
      requestBody: Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody),
      requestHeaders: request.headers,
      status: 'received',
      receivedAt: new Date()
    });

    // 调用业务 handler（若注入）
    if (typeof options.onInbound === 'function') {
      try {
        await options.onInbound(request, {
          tenantId,
          endpoint,
          webhookId,
          rawBody,
          inboxId: inboxRecord.id,
          fastify
        });
        inboxRecord.status = 'processed';
      } catch (error) {
        inboxRecord.status = 'failed';
        inboxRecord.error = error.message;
      }
      await inboxRecord.save();
    }

    // 立即返回 2xx，业务处理由 handler 决定
    reply?.code?.(200);
    return { id: inboxRecord.id, webhookId, status: inboxRecord.status };
  };

  const listInbox = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = utils.resolveTenantId(authenticatePayload) != null
      ? { tenantId: utils.resolveTenantId(authenticatePayload) }
      : {};
    if (params.status) {
      where.status = params.status;
    }
    const { count, rows } = await models.inbox.findAndCountAll({ where, offset, limit, order: [['receivedAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  fastify[options.name].services.inbound = { receive, listInbox };
});
