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
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(payload || {}))
      .digest('hex');
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  const isUniqueError = error => error?.name === 'SequelizeUniqueConstraintError' || /UNIQUE constraint failed|duplicate key value/i.test(String(error?.message || ''));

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
        const error = new Error('幂等键已用于不同的请求内容');
        error.statusCode = 409;
        throw error;
      }
      return { hit: true, response: record.response };
    }
    return { hit: false, key: idempotencyKey, endpoint: endpointName, tenantId, fingerprint };
  };

  /**
   * 兼容旧接口：直接写入结果（新代码走 claim/finish）。
   * 唯一索引带 `deleted_at IS NULL` 条件，软删记录不占键位，直接复用未删记录或新建即可。
   */
  const storeIdempotency = async (context, response) => {
    if (!context || !context.key) {
      return;
    }
    const scope = { key: context.key, endpoint: context.endpoint, tenantId: context.tenantId };
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL);
    const existing = await models.idempotency.findOne({ where: scope });
    if (existing) {
      await existing.update({ fingerprint: context.fingerprint, response, expiresAt });
      return;
    }
    await models.idempotency.create({ ...scope, fingerprint: context.fingerprint, response, expiresAt });
  };

  // 并发同键请求：抢不到占位的请求最多等既有请求这么久，超时返回 409 而不是重复建消息
  const INFLIGHT_WAIT_MS = Number(options.idempotencyInflightWaitMs ?? 2000);
  const INFLIGHT_POLL_MS = 50;
  // 占位后进程崩溃会留下「永远处理中」的空结果，超过该时长视为僵死占位并接管
  const STALE_CLAIM_MS = Number(options.idempotencyStaleMs ?? 5 * 60 * 1000);

  /**
   * 幂等占位：靠唯一索引 `(tenant_id, endpoint, key)` 抢占，抢到的一方负责写结果。
   * - hit：已有结果，直接返回缓存响应
   * - claimed：抢到占位，调用方必须 finish 或 release
   */
  const claimIdempotency = async (authenticatePayload, idempotencyKey, endpointName, payload) => {
    if (!idempotencyKey) {
      return { claimed: false };
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const scope = { key: idempotencyKey, endpoint: endpointName, tenantId };
    const fingerprint = bodyFingerprint(payload);
    const createClaim = () => models.idempotency.create({ ...scope, fingerprint, response: null, expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL) });

    try {
      return { claimed: true, record: await createClaim() };
    } catch (error) {
      if (!isUniqueError(error)) {
        throw error;
      }
    }

    const deadline = Date.now() + INFLIGHT_WAIT_MS;
    for (;;) {
      const record = await models.idempotency.findOne({ where: scope });
      if (!record) {
        // 占位方失败回滚（软删）了，重新抢一次
        try {
          return { claimed: true, record: await createClaim() };
        } catch (error) {
          if (!isUniqueError(error)) {
            throw error;
          }
        }
      } else if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
        // 过期占位直接接管，避免过期记录把 key 永久锁死
        await record.update({ fingerprint, response: null, expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL) });
        return { claimed: true, record };
      } else if (!record.response && record.updatedAt && Date.now() - new Date(record.updatedAt).getTime() >= STALE_CLAIM_MS) {
        // 占位方已僵死（进程崩溃 / 超时），接管重试
        await record.update({ fingerprint, response: null, expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL) });
        return { claimed: true, record };
      } else if (record.fingerprint && record.fingerprint !== fingerprint) {
        const conflict = new Error('幂等键已用于不同的请求内容');
        conflict.statusCode = 409;
        throw conflict;
      } else if (record.response) {
        return { hit: true, response: record.response };
      }

      if (Date.now() >= deadline) {
        const busy = new Error('相同幂等键的请求正在处理中，请稍后重试');
        busy.statusCode = 409;
        throw busy;
      }
      await sleep(INFLIGHT_POLL_MS);
    }
  };

  const finishIdempotency = async (claim, response) => {
    if (!claim?.claimed || !claim.record) {
      return;
    }
    try {
      await claim.record.update({ response });
    } catch (error) {
      // 结果写失败不能影响业务：消息已落库，重试会命中 eventId / 幂等键冲突
      fastify.log?.warn?.({ err: error }, '幂等结果写入失败');
    }
  };

  const releaseIdempotency = async claim => {
    if (!claim?.claimed || !claim.record) {
      return;
    }
    try {
      // 唯一索引只覆盖 deleted_at IS NULL，软删即释放键位
      await claim.record.destroy();
    } catch (error) {
      fastify.log?.warn?.({ err: error }, '幂等占位释放失败');
    }
  };

  const create = async (authenticatePayload, data, meta = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.type) {
      throw new Error('事件类型 type 不能为空');
    }
    if (!/^[A-Za-z0-9._-]+$/.test(data.type)) {
      throw new Error('事件类型只能包含字母数字与 -_. 字符');
    }

    const claim = await claimIdempotency(authenticatePayload, meta.idempotencyKey, meta.idempotencyEndpoint || 'message.create', data);
    if (claim.hit) {
      return { ...claim.response, idempotent: true };
    }

    try {
      if (data.eventId) {
        const exists = await models.message.findOne({ where: tenantWhere(authenticatePayload, { eventId: data.eventId }) });
        if (exists) {
          const result = { id: exists.id, eventId: exists.eventId, duplicate: true };
          await finishIdempotency(claim, result);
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
        // 无匹配端点：入库但不投递，标记 aborted 以区别于真实投递成功
        record.status = 'aborted';
        await record.save();
      }

      const result = { id: record.id, eventId: record.eventId, status: record.status, endpoints: endpoints.length };
      await finishIdempotency(claim, result);

      if (services.operational?.emit) {
        await services.operational.emit(authenticatePayload, 'message.created', { messageId: record.id, applicationId: data.applicationId, type: data.type });
      }

      return result;
    } catch (error) {
      // 业务失败要释放占位，否则同键重试会被判成「处理中」
      await releaseIdempotency(claim);
      throw error;
    }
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

  /** 清空 payload（合规模式 / 保留期到期）；内部调用可不带租户校验 */
  const purgePayload = async id => {
    const record = await models.message.findByPk(id);
    if (!record) {
      return false;
    }
    record.payload = null;
    record.rawBody = null;
    await record.save();
    // attempt 里存了发送快照，只清 message 会把明文留在投递记录里（合规清除必须一并覆盖）
    await models.attempt.update({ requestBody: null, transformedBody: null }, { where: { messageId: record.id } });
    return true;
  };

  /** 单条清除：租户作用域 */
  const expunge = async (authenticatePayload, { id } = {}) => {
    if (!id) {
      throw new Error('缺少消息 ID');
    }
    const record = await models.message.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('消息不存在');
    }
    await purgePayload(record.id);
    return { id: record.id, expunged: true };
  };

  /** 批量清除：ids 列表 */
  const expungeBatch = async (authenticatePayload, { ids } = {}) => {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('ids 不能为空');
    }
    const rows = await models.message.findAll({
      where: tenantWhere(authenticatePayload, { id: { [Op.in]: ids } })
    });
    let expunged = 0;
    for (const row of rows) {
      if (await purgePayload(row.id)) {
        expunged += 1;
      }
    }
    return { expunged, requested: ids.length };
  };

  /** 按应用清除：可选时间窗 */
  const expungeByApplication = async (authenticatePayload, { applicationId, startTime, endTime } = {}) => {
    if (!applicationId) {
      throw new Error('缺少应用 ID');
    }
    const where = tenantWhere(authenticatePayload, { applicationId });
    if (startTime || endTime) {
      where.createdAt = {};
      if (startTime) where.createdAt[Op.gte] = new Date(startTime);
      if (endTime) where.createdAt[Op.lte] = new Date(endTime);
    }
    const rows = await models.message.findAll({ where, attributes: ['id'] });
    let expunged = 0;
    for (const row of rows) {
      if (await purgePayload(row.id)) {
        expunged += 1;
      }
    }
    return { expunged, applicationId };
  };

  fastify[options.name].services.message = {
    create,
    createBatch,
    detail,
    list,
    purgePayload,
    expunge,
    expungeBatch,
    expungeByApplication,
    checkIdempotency,
    storeIdempotency,
    claimIdempotency,
    finishIdempotency,
    generateId
  };
});
