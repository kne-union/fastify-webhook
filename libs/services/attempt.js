'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, Op } = ctx;

  /** 为一条消息+端点创建待投递记录 */
  const createPending = async (tenantId, message, endpoint) => {
    return models.attempt.create({
      tenantId,
      messageId: message.id,
      endpointId: endpoint.id,
      webhookId: message.uid || generateId('msg'),
      requestHeaders: endpoint.headers || {},
      requestBody: message.rawBody,
      status: 'pending',
      retryCount: 0,
      nextAttemptAt: new Date()
    });
  };

  const detail = async (authenticatePayload, { id }) => {
    const record = await models.attempt.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('投递记录不存在');
    }
    return record;
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.messageId) {
      where.messageId = params.messageId;
    }
    if (params.endpointId) {
      where.endpointId = params.endpointId;
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.retryCount !== undefined) {
      where.retryCount = Number(params.retryCount);
    }
    if (params.startTime || params.endTime) {
      where.startAt = {};
      if (params.startTime) {
        where.startAt[Op.gte] = new Date(params.startTime);
      }
      if (params.endTime) {
        where.startAt[Op.lte] = new Date(params.endTime);
      }
    }
    const { count, rows } = await models.attempt.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  /** 单条重放：复用原 webhookId，重置重试计数 */
  const resend = async (authenticatePayload, { id }) => {
    const record = await models.attempt.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('投递记录不存在');
    }
    record.status = 'pending';
    record.retryCount = 0;
    record.nextAttemptAt = new Date();
    record.responseStatus = null;
    record.responseBody = null;
    record.error = null;
    record.endAt = null;
    record.duration = null;
    await record.save();

    const message = await models.message.findOne({ where: { tenantId: record.tenantId, id: record.messageId } });
    if (message) {
      message.status = 'pending';
      await message.save();
    }
    return { id: record.id, status: 'pending' };
  };

  /** 批量恢复失败消息：按起始时间筛选 */
  const recoverFailed = async (authenticatePayload, { startTime, applicationId } = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, status: 'failed' };
    if (startTime) {
      where.createdAt = { [Op.gte]: new Date(startTime) };
    }
    if (applicationId) {
      where.applicationId = applicationId;
    }
    const messages = await models.message.findAll({ where });
    let count = 0;
    for (const message of messages) {
      const attempts = await models.attempt.findAll({ where: { tenantId, messageId: message.id, status: 'failed' } });
      for (const attempt of attempts) {
        attempt.status = 'pending';
        attempt.retryCount = 0;
        attempt.nextAttemptAt = new Date();
        attempt.error = null;
        await attempt.save();
        count++;
      }
      message.status = 'pending';
      await message.save();
    }
    return { recovered: count, messages: messages.length };
  };

  /** 补发从未投递过的消息 */
  const replayMissing = async (authenticatePayload, { startTime, applicationId } = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, status: 'success' };
    if (startTime) {
      where.createdAt = { [Op.gte]: new Date(startTime) };
    }
    if (applicationId) {
      where.applicationId = applicationId;
    }
    const messages = await models.message.findAll({ where });
    let count = 0;
    for (const message of messages) {
      const existing = await models.attempt.count({ where: { tenantId, messageId: message.id } });
      if (existing > 0) {
        continue;
      }
      const endpoints = await servicesForReplay().endpoint.findMatching(tenantId, message.applicationId, message);
      for (const endpoint of endpoints) {
        await createPending(tenantId, message, endpoint);
        count++;
      }
    }
    return { replayed: count, messages: messages.length };
  };

  // 延迟引用 service，避免模块初始化顺序问题
  let lazyServices = null;
  const servicesForReplay = () => lazyServices || (lazyServices = fastify[options.name].services);

  fastify[options.name].services.attempt = {
    createPending,
    detail,
    list,
    resend,
    recoverFailed,
    replayMissing
  };
});
