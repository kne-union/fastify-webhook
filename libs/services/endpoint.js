'use strict';

const fp = require('fastify-plugin');
const { generateSecret } = require('../utils/signature');
const { generateToken } = require('../utils/common');
const { createKeyedLock, withMergeLock } = require('../utils/merge-lock');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, services, Op } = ctx;

  const maskSecret = secret => (secret ? `${secret.slice(0, 9)}***` : secret);

  const decorate = record => {
    if (!record) {
      return record;
    }
    const plain = record.get ? record.get({ plain: true }) : { ...record };
    plain.secret = maskSecret(plain.secret);
    return plain;
  };

  const create = async (authenticatePayload, data) => {
    const payload = { ...data, tenantId: utils.resolveTenantId(authenticatePayload) };
    if (!payload.applicationId) {
      throw new Error('缺少应用 ID');
    }
    if (!payload.url && payload.kind !== 'polling' && payload.kind !== 'sink') {
      throw new Error('端点 URL 不能为空');
    }
    if (payload.url && !options.allowPrivateUrl && utils.isPrivateUrl(payload.url)) {
      throw new Error('不允许使用私网地址作为端点 URL');
    }
    utils.assertOutboundAuthConfig(payload.options);
    if (!payload.secret) {
      payload.secret = generateSecret();
    }
    if (payload.uid) {
      // uid 是全局唯一（入站公共入口 /webhook/invoke/:uid 不带租户信息），
      // 不能按租户预查，否则跨租户同 uid 会绕过预查直接撞库
      const exists = await models.endpoint.findOne({ where: { uid: payload.uid } });
      if (exists) {
        if (String(exists.tenantId || '') !== String(payload.tenantId || '')) {
          const error = new Error('端点 uid 已被其他租户占用');
          error.statusCode = 409;
          throw error;
        }
        return decorate(exists);
      }
    }
    const record = await models.endpoint.create(payload);
    if (record.kind === 'polling') {
      await models.pollingEndpoint.create({
        tenantId: payload.tenantId,
        endpointId: record.id,
        tokenHash: utils.hashToken(generateToken()),
        apiKeyHash: utils.hashToken(generateToken())
      });
    }
    // 创建响应是拿到签名密钥明文的唯一时机：详情/列表/保存统一脱敏，
    // 若这里也掩码，自动生成的密钥调用方永远拿不到，只能靠轮换重置
    return { ...decorate(record), secret: record.secret };
  };

  const save = async (authenticatePayload, data) => {
    if (!data.id) {
      throw new Error('缺少端点 ID');
    }
    const record = await models.endpoint.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('端点不存在');
    }
    const allowed = ['name', 'url', 'direction', 'type', 'kind', 'eventTypes', 'channels', 'headers', 'throttleRate', 'status', 'rate', 'expireAt', 'options', 'description', 'metadata'];
    allowed.forEach(key => {
      if (data[key] !== undefined) {
        record[key] = data[key];
      }
    });
    if (data.url && !options.allowPrivateUrl && utils.isPrivateUrl(data.url)) {
      throw new Error('不允许使用私网地址作为端点 URL');
    }
    if (data.options !== undefined) {
      utils.assertOutboundAuthConfig(data.options);
    }
    await record.save();
    return decorate(record);
  };

  const withHeaderLock = createKeyedLock();

  /** 仅更新 headers，默认 merge 避免并发整单覆盖（PG 行锁 / SQLite 进程锁） */
  const saveHeaders = async (authenticatePayload, { id, headers, mode = 'merge' } = {}) => {
    if (!id) {
      throw new Error('缺少端点 ID');
    }
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      throw new Error('headers 必须是对象');
    }
    const sequelize = fastify.sequelize.instance;
    return withMergeLock({
      sequelize,
      withProcessLock: runner => withHeaderLock(id, runner),
      loadRecord: async queryOptions => {
        const record = await models.endpoint.findOne(Object.assign({ where: tenantWhere(authenticatePayload, { id }) }, queryOptions));
        if (!record) {
          throw new Error('端点不存在');
        }
        return record;
      },
      apply: async (record, { transaction } = {}) => {
        if (mode === 'replace') {
          record.headers = headers;
        } else {
          record.headers = Object.assign({}, record.headers || {}, headers);
        }
        record.changed('headers', true);
        await record.save(transaction ? { transaction } : undefined);
        return decorate(record);
      }
    });
  };

  /** 轮换签名密钥，返回明文密钥（仅此一次） */
  const rotateSecret = async (authenticatePayload, { id }) => {
    const record = await models.endpoint.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('端点不存在');
    }
    const secret = generateSecret();
    record.secret = secret;
    record.version = (record.version || 1) + 1;
    await record.save();
    return { secret };
  };

  const setStatus = async (authenticatePayload, { id, status, reason }) => {
    const record = await models.endpoint.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('端点不存在');
    }
    record.status = status;
    if (status === 'active') {
      record.disabledReason = null;
      record.failureCount = 0;
      record.firstFailureAt = null;
      record.lastFailureAt = null;
      if (services.operational?.emit) {
        await services.operational.emit(authenticatePayload, 'endpoint.enabled', { endpointId: id });
      }
    } else {
      record.disabledReason = reason || null;
    }
    await record.save();
    return decorate(record);
  };

  const remove = async (authenticatePayload, { id }) => {
    await models.endpoint.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    await models.transformation.destroy({ where: tenantWhere(authenticatePayload, { endpointId: id }) });
    await models.pollingEndpoint.destroy({ where: tenantWhere(authenticatePayload, { endpointId: id }) });
    await models.pollingConsumer.destroy({ where: tenantWhere(authenticatePayload, { endpointId: id }) });
    return {};
  };

  const detail = async (authenticatePayload, { id, uid }) => {
    const where = tenantWhere(authenticatePayload);
    if (id) {
      where.id = id;
    } else if (uid) {
      where.uid = uid;
    } else {
      throw new Error('必须提供 id 或 uid');
    }
    const record = await models.endpoint.findOne({ where });
    if (!record) {
      throw new Error('端点不存在');
    }
    return decorate(record);
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.applicationId) {
      where.applicationId = params.applicationId;
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.kind) {
      where.kind = params.kind;
    }
    if (params.direction) {
      where.direction = params.direction;
    }
    if (params.name) {
      where.name = { [Op.like]: `%${params.name}%` };
    }
    const { count, rows } = await models.endpoint.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows.map(decorate), totalCount: count };
  };

  /** 找出匹配某条消息的所有活跃出站端点 */
  const findMatching = async (tenantId, applicationId, message) => {
    const endpoints = await models.endpoint.findAll({
      where: {
        tenantId,
        applicationId,
        direction: 'outbound',
        status: 'active',
        kind: { [Op.in]: ['http', 'fifo', 'polling'] }
      }
    });
    return endpoints.filter(endpoint => utils.endpointMatches(endpoint, message));
  };

  /** 记录一次投递失败，判断是否达到自动禁用条件 */
  const recordFailure = async (tenantId, endpointId, environment) => {
    const settings = environment?.settings || {};
    if (settings.autoDisable === false) {
      return false;
    }
    const record = await models.endpoint.findOne({ where: { tenantId, id: endpointId } });
    if (!record || record.status !== 'active') {
      return false;
    }
    const now = new Date();
    const first = record.firstFailureAt ? new Date(record.firstFailureAt) : now;
    const failureCount = (record.failureCount || 0) + 1;
    const withinFiveDays = now.getTime() - first.getTime() <= 5 * 24 * 60 * 60 * 1000;
    const within24hMultiple = failureCount >= 2 && now.getTime() - first.getTime() <= 24 * 60 * 60 * 1000;
    const spanOver12h = now.getTime() - first.getTime() >= 12 * 60 * 60 * 1000;

    if (!record.firstFailureAt) {
      record.firstFailureAt = now;
    }
    record.lastFailureAt = now;
    record.failureCount = failureCount;
    await record.save();

    if (withinFiveDays && within24hMultiple && spanOver12h) {
      record.status = 'disabled';
      record.disabledReason = '连续 5 天投递全部失败，自动禁用';
      await record.save();
      if (services.operational?.emit) {
        await services.operational.emit({ tenantId }, 'endpoint.disabled', { endpointId, reason: record.disabledReason });
      }
      return true;
    }
    return false;
  };

  /** 重置失败计数（投递成功时） */
  // 兼容旧调用 resetFailure(endpointId)：旧签名按全局租户处理
  const resetFailure = async (tenantIdOrEndpointId, endpointId) => {
    const tenantId = endpointId === undefined ? '' : tenantIdOrEndpointId;
    const id = endpointId === undefined ? tenantIdOrEndpointId : endpointId;
    const record = endpointId === undefined ? await models.endpoint.findByPk(tenantIdOrEndpointId) : await models.endpoint.findOne({ where: { tenantId, id } });
    if (!record) {
      return;
    }
    record.failureCount = 0;
    record.firstFailureAt = null;
    record.lastFailureAt = null;
    await record.save();
  };

  fastify[options.name].services.endpoint = {
    create,
    save,
    saveHeaders,
    remove,
    detail,
    list,
    setStatus,
    rotateSecret,
    findMatching,
    recordFailure,
    resetFailure,
    decorate,
    maskSecret
  };
});
