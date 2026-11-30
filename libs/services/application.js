'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const { models, utils, pageParams, tenantWhere, services, Op } = fastify[options.name].context;

  const normalize = (data, authenticatePayload) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    return { ...data, tenantId };
  };

  // 环境归属校验：只允许引用当前租户（或全局）存在的环境，避免跨租户/悬空 environmentId
  const assertEnvironment = async (authenticatePayload, environmentId) => {
    if (environmentId == null || environmentId === '') {
      return;
    }
    const exists = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id: environmentId }) });
    if (!exists) {
      throw new Error('环境不存在');
    }
  };

  const create = async (authenticatePayload, data) => {
    const payload = normalize(data, authenticatePayload);
    if (!payload.name) {
      throw new Error('应用名称不能为空');
    }
    await assertEnvironment(authenticatePayload, payload.environmentId);
    if (payload.uid) {
      const exists = await models.application.findOne({ where: tenantWhere(authenticatePayload, { uid: payload.uid }) });
      if (exists) {
        return exists;
      }
    }
    const record = await models.application.create(payload);
    if (services.operational?.emit) {
      await services.operational.emit(authenticatePayload, 'application.created', { applicationId: record.id, name: record.name });
    }
    return record;
  };

  const save = async (authenticatePayload, data) => {
    if (!data.id) {
      throw new Error('缺少应用 ID');
    }
    const record = await models.application.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('应用不存在');
    }
    await assertEnvironment(authenticatePayload, data.environmentId);
    const allowed = ['name', 'description', 'throttleRate', 'status', 'region', 'metadata', 'environmentId'];
    allowed.forEach(key => {
      if (data[key] !== undefined) {
        record[key] = data[key];
      }
    });
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id }) => {
    if (!id) {
      throw new Error('缺少应用 ID');
    }
    await models.endpoint.destroy({ where: tenantWhere(authenticatePayload, { applicationId: id }) });
    await models.application.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    if (services.operational?.emit) {
      await services.operational.emit(authenticatePayload, 'application.removed', { applicationId: id });
    }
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
    const record = await models.application.findOne({ where });
    if (!record) {
      throw new Error('应用不存在');
    }
    return record;
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.name) {
      where.name = { [Op.like]: `%${params.name}%` };
    }
    if (params.status) {
      where.status = params.status;
    }
    if (params.uid) {
      where.uid = params.uid;
    }
    if (params.environmentId != null && params.environmentId !== '') {
      where.environmentId = params.environmentId;
    }
    if (params.region) {
      where.region = params.region;
    }
    const { count, rows } = await models.application.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  fastify[options.name].services.application = { create, save, remove, detail, list, normalize };
});
