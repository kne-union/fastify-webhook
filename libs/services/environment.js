'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const { models, utils, tenantWhere } = fastify[options.name].context;

  const create = async (authenticatePayload, data = {}) => {
    if (!data.name) {
      throw new Error('环境名称不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const payload = {
      tenantId,
      name: data.name,
      region: data.region || 'default',
      uid: data.uid,
      settings: data.settings || {}
    };
    if (payload.uid) {
      const exists = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { uid: payload.uid }) });
      if (exists) {
        throw new Error('环境外部 ID 已存在');
      }
    }
    return models.environment.create(payload);
  };

  const list = async authenticatePayload => {
    const rows = await models.environment.findAll({
      where: tenantWhere(authenticatePayload),
      order: [['createdAt', 'DESC']]
    });
    return { list: rows };
  };

  const save = async (authenticatePayload, data = {}) => {
    if (data.id == null) {
      throw new Error('缺少环境 ID');
    }
    const record = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('环境不存在');
    }
    if (data.name !== undefined) record.name = data.name;
    if (data.region !== undefined) record.region = data.region;
    if (data.uid !== undefined) record.uid = data.uid;
    if (data.settings !== undefined) record.settings = data.settings;
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id } = {}) => {
    if (id == null) {
      throw new Error('缺少环境 ID');
    }
    const record = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('环境不存在');
    }
    const appCount = await models.application.count({
      where: tenantWhere(authenticatePayload, { environmentId: record.id })
    });
    if (appCount > 0) {
      throw new Error(`环境下仍有 ${appCount} 个应用，无法删除`);
    }
    await record.destroy();
    return {};
  };

  fastify[options.name].services.environment = { create, list, save, remove };
});
