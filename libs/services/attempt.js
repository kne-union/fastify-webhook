'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');
const { POLLING_HOLD_AT } = require('../constants');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, Op } = ctx;

  /**
   * Polling 端点不走出站投递：attempt 只作为待消费队列。
   * nextAttemptAt 固定在 POLLING_HOLD_AT，避免调度器按“到期”反复拉起，实际消费由 polling.consume 按 id 顺序驱动。
   */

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
      nextAttemptAt: endpoint.kind === 'polling' ? POLLING_HOLD_AT : new Date()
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
      // 与 message/list 保持一致按记录创建时间过滤；startAt 只有真正发起投递后才有值，
      // 用它过滤会把 pending / polling 待消费的记录整批漏掉
      where.createdAt = {};
      if (params.startTime) {
        where.createdAt[Op.gte] = new Date(params.startTime);
      }
      if (params.endTime) {
        where.createdAt[Op.lte] = new Date(params.endTime);
      }
    }
    const { count, rows } = await models.attempt.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  // 延迟引用 service，避免模块初始化顺序问题
  let lazyServices = null;
  const servicesForReplay = () => lazyServices || (lazyServices = fastify[options.name].services);

  /** 单条重放：复用原 webhookId，重置重试计数 */
  const resend = async (authenticatePayload, { id }) => {
    const record = await models.attempt.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('投递记录不存在');
    }
    const endpoint = await models.endpoint.findOne({ where: { tenantId: record.tenantId, id: record.endpointId } });

    // Polling 端点没有出站投递：已提交的 attempt id 已小于 consumer offset，
    // 原地重置为 pending 永远拉不到，必须push一条新的队列记录（新 id 才会被 consume 扫到）
    if (endpoint && endpoint.kind === 'polling') {
      const created = await models.attempt.create({
        tenantId: record.tenantId,
        messageId: record.messageId,
        endpointId: record.endpointId,
        webhookId: record.webhookId,
        requestHeaders: record.requestHeaders || {},
        requestBody: record.requestBody,
        status: 'pending',
        retryCount: 0,
        nextAttemptAt: POLLING_HOLD_AT
      });
      const message = await models.message.findOne({ where: { tenantId: record.tenantId, id: record.messageId } });
      if (message) {
        message.status = 'pending';
        await message.save();
      }
      return { id: created.id, status: 'pending' };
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

  /** 批量恢复失败消息：按起始时间筛选（同步实现） */
  const recoverFailedSync = async (authenticatePayload, { startTime, applicationId } = {}) => {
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

  /**
   * 补发从未投递过的消息（同步实现）。
   * 候选：没有 attempt 的消息。`aborted` 表示创建时没有匹配端点，补上端点后正是要靠这里补投，
   * 因此必须和 `success` 一起纳入；否则该状态的消息永远无法补投。
   */
  const replayMissingSync = async (authenticatePayload, { startTime, applicationId } = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, status: { [Op.in]: ['success', 'aborted'] } };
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
      if (!endpoints.length) {
        continue;
      }
      // 先复位状态再建 attempt：finalizeMessage 会跳过 aborted，不复位则投递成功后状态仍是 aborted
      if (message.status === 'aborted') {
        message.status = 'pending';
        await message.save();
      }
      for (const endpoint of endpoints) {
        await createPending(tenantId, message, endpoint);
        count++;
      }
    }
    return { replayed: count, messages: messages.length };
  };

  const estimateFailedMessages = async (authenticatePayload, { startTime, applicationId } = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, status: 'failed' };
    if (startTime) where.createdAt = { [Op.gte]: new Date(startTime) };
    if (applicationId) where.applicationId = applicationId;
    return models.message.count({ where });
  };

  const estimateReplayCandidates = async (authenticatePayload, { startTime, applicationId } = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, status: { [Op.in]: ['success', 'aborted'] } };
    if (startTime) where.createdAt = { [Op.gte]: new Date(startTime) };
    if (applicationId) where.applicationId = applicationId;
    return models.message.count({ where });
  };

  const recoverFailed = async (authenticatePayload, params = {}) => {
    const { taskBridge } = servicesForReplay();
    return taskBridge.runOrEnqueue({
      type: taskBridge.TASK_TYPES.recoverFailed,
      authenticatePayload,
      input: params,
      estimateCount: () => estimateFailedMessages(authenticatePayload, params),
      syncRunner: () => recoverFailedSync(authenticatePayload, params)
    });
  };

  const replayMissing = async (authenticatePayload, params = {}) => {
    const { taskBridge } = servicesForReplay();
    return taskBridge.runOrEnqueue({
      type: taskBridge.TASK_TYPES.replayMissing,
      authenticatePayload,
      input: params,
      estimateCount: () => estimateReplayCandidates(authenticatePayload, params),
      syncRunner: () => replayMissingSync(authenticatePayload, params)
    });
  };

  /**
   * 按消息 ID 列表精确补发；可选 endpointId 限定端点。
   * 已有 attempt 则 resend，没有则 createPending。
   */
  const bulkReplay = async (authenticatePayload, { msgIds, endpointId } = {}) => {
    if (!Array.isArray(msgIds) || msgIds.length === 0) {
      throw new Error('msgIds 不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const messages = await models.message.findAll({
      where: tenantWhere(authenticatePayload, { id: { [Op.in]: msgIds } })
    });
    let replayed = 0;
    for (const message of messages) {
      let endpoints;
      if (endpointId != null && endpointId !== '') {
        const endpoint = await models.endpoint.findOne({
          where: tenantWhere(authenticatePayload, { id: endpointId, applicationId: message.applicationId })
        });
        if (!endpoint) {
          continue;
        }
        endpoints = [endpoint];
      } else {
        endpoints = await servicesForReplay().endpoint.findMatching(tenantId, message.applicationId, message);
      }
      if (!endpoints.length) {
        continue;
      }
      if (message.status === 'aborted') {
        message.status = 'pending';
        await message.save();
      }
      for (const endpoint of endpoints) {
        const existing = await models.attempt.findOne({
          where: { tenantId, messageId: message.id, endpointId: endpoint.id },
          order: [['createdAt', 'DESC']]
        });
        if (existing) {
          await resend(authenticatePayload, { id: existing.id });
        } else {
          await createPending(tenantId, message, endpoint);
          if (message.status !== 'pending') {
            message.status = 'pending';
            await message.save();
          }
        }
        replayed += 1;
      }
    }
    return { replayed, messages: messages.length };
  };

  /** 清除投递响应体（合规）；按 ids / messageId / applicationId+时间窗 */
  const clearResponseBody = async (authenticatePayload, params = {}) => {
    const where = tenantWhere(authenticatePayload);
    if (Array.isArray(params.ids) && params.ids.length) {
      where.id = { [Op.in]: params.ids };
    } else if (params.messageId) {
      where.messageId = params.messageId;
    } else if (params.applicationId) {
      const messageWhere = tenantWhere(authenticatePayload, { applicationId: params.applicationId });
      if (params.startTime || params.endTime) {
        messageWhere.createdAt = {};
        if (params.startTime) messageWhere.createdAt[Op.gte] = new Date(params.startTime);
        if (params.endTime) messageWhere.createdAt[Op.lte] = new Date(params.endTime);
      }
      const messages = await models.message.findAll({ where: messageWhere, attributes: ['id'] });
      where.messageId = { [Op.in]: messages.map(item => item.id) };
    } else if (params.startTime || params.endTime) {
      where.createdAt = {};
      if (params.startTime) where.createdAt[Op.gte] = new Date(params.startTime);
      if (params.endTime) where.createdAt[Op.lte] = new Date(params.endTime);
    } else {
      throw new Error('必须提供 ids / messageId / applicationId / 时间窗 之一');
    }
    const [cleared] = await models.attempt.update({ responseBody: null, responseHeaders: {} }, { where });
    return { cleared };
  };

  fastify[options.name].services.attempt = {
    createPending,
    detail,
    list,
    resend,
    recoverFailed,
    recoverFailedSync,
    replayMissing,
    replayMissingSync,
    bulkReplay,
    clearResponseBody
  };
});
