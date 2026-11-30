'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');
const { DEFAULT_PAYLOAD_RETENTION_DAYS } = require('../constants');

const IDEMPOTENCY_TTL = 12 * 60 * 60 * 1000; // 12 小时

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, services, Op } = ctx;

  const bodyFingerprint = payload => {
    const crypto = require('node:crypto');
    return crypto.createHash('sha256').update(JSON.stringify(payload || {})).digest('hex');
  };

  /** 幂等检查：相同 key + endpoint + tenant + 指纹在 12h 内返回缓存响应 */
  const checkIdempotency = async (authenticatePayload, idempotencyKey, endpointName, payload) => {
    if (!idempotencyKey) {
      return { hit: false };
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const fingerprint = bodyFingerprint(payload);
    const record = await models.idempotency.findOne({
      where: {
        key: idempotencyKey,
        endpoint: endpointName,
        tenantId,
        expiresAt: { [Op.gt]: new Date() }
      }
    });
    if (record) {
      if (record.fingerprint && record.fingerprint !== fingerprint) {
        throw new Error('幂等键已用于不同的请求内容');
      }
      return { hit: true, response: record.response };
    }
    return { hit: false, key: idempotencyKey, endpoint: endpointName, tenantId, fingerprint };
  };

  const storeIdempotency = async (context, response) => {
    if (!context || !context.key) {
      return;
    }
    await models.idempotency.create({
      key: context.key,
      endpoint: context.endpoint,
      tenantId: context.tenantId,
      fingerprint: context.fingerprint,
      response,
      expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL)
    });
  };

  const create = async (authenticatePayload, data, meta = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.type) {
      throw new Error('事件类型 type 不能为空');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(data.type)) {
      throw new Error('事件类型只能包含字母数字与 -_. 字符');
    }

    const idempotencyContext = meta.idempotencyKey
      ? await checkIdempotency(authenticatePayload, meta.idempotencyKey, meta.idempotencyEndpoint || 'message.create', data)
      : { hit: false };
    if (idempotencyContext.hit) {
      return { ...idempotencyContext.response, idempotent: true };
    }

    if (data.eventId) {
      const exists = await models.message.findOne({ where: tenantWhere(authenticatePayload, { eventId: data.eventId }) });
      if (exists) {
        const result = { id: exists.id, eventId: exists.eventId, duplicate: true };
        await storeIdempotency(idempotencyContext, result);
        return result;
      }
    }

    const rawBody = typeof data.payload === 'string' ? data.payload : JSON.stringify(data.payload || {});
    const record = await models.message.create({
      tenantId,
      applicationId: data.applicationId,
      environmentId: data.environmentId,
      uid: data.uid,
      eventId: data.eventId,
      type: data.type,
      channels: data.channels || [],
      payload: data.payload,
      rawBody,
      payloadRetentionPeriod: data.payloadRetentionPeriod ?? DEFAULT_PAYLOAD_RETENTION_DAYS,
      status: 'pending',
      region: data.region || options.region || 'default',
      source: meta.source || 'api',
      metadata: data.metadata || {}
    });

    // 扇出：找出所有匹配的端点并创建待投递记录
    const endpoints = await services.endpoint.findMatching(tenantId, data.applicationId, record);
    for (const endpoint of endpoints) {
      await services.attempt.createPending(tenantId, record, endpoint);
    }

    if (endpoints.length === 0) {
      // 无匹配端点：消息只入库，不投递，标记为 success 避免一直 pending
      record.status = 'success';
      await record.save();
    }

    const result = { id: record.id, eventId: record.eventId, status: record.status, endpoints: endpoints.length };
    await storeIdempotency(idempotencyContext, result);

    if (services.operational?.emit) {
      await services.operational.emit(authenticatePayload, 'message.created', { messageId: record.id, applicationId: data.applicationId, type: data.type });
    }

    return result;
  };

  const createBatch = async (authenticatePayload, data) => {
    const { messages = [] } = data || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new Error('messages 不能为空');
    }
    const results = [];
    for (const item of messages) {
      results.push(await create(authenticatePayload, item));
    }
    return { list: results, total: results.length };
  };

  const detail = async (authenticatePayload, { id, uid, eventId }) => {
    const where = tenantWhere(authenticatePayload);
    if (id) {
      where.id = id;
    } else if (uid) {
      where.uid = uid;
    } else if (eventId) {
      where.eventId = eventId;
    } else {
      throw new Error('必须提供 id / uid / eventId 之一');
    }
    const record = await models.message.findOne({ where });
    if (!record) {
      throw new Error('消息不存在');
    }
    return record;
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.applicationId) {
      where.applicationId = params.applicationId;
    }
    if (params.type) {
      where.type = params.type;
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.eventId) {
      where.eventId = params.eventId;
    }
    if (params.startTime || params.endTime) {
      where.createdAt = {};
      if (params.startTime) {
        where.createdAt[Op.gte] = new Date(params.startTime);
      }
      if (params.endTime) {
        where.createdAt[Op.lte] = new Date(params.endTime);
      }
    }
    const { count, rows } = await models.message.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  /** 清空 payload（合规模式 / 保留期到期） */
  const purgePayload = async (id) => {
    const record = await models.message.findByPk(id);
    if (!record) {
      return;
    }
    record.payload = null;
    record.rawBody = null;
    await record.save();
  };

  fastify[options.name].services.message = {
    create,
    createBatch,
    detail,
    list,
    purgePayload,
    checkIdempotency,
    storeIdempotency,
    generateId
  };
});
