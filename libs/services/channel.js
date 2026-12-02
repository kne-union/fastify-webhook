'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const { models, utils, pageParams, tenantWhere, Op } = fastify[options.name].context;

  const assertApplication = async (authenticatePayload, applicationId) => {
    if (applicationId == null || applicationId === '') {
      throw new Error('缺少应用 ID');
    }
    const app = await models.application.findOne({ where: tenantWhere(authenticatePayload, { id: applicationId }) });
    if (!app) {
      throw new Error('应用不存在');
    }
    return app;
  };

  const create = async (authenticatePayload, data) => {
    if (!data.name) {
      throw new Error('Channel 名称不能为空');
    }
    await assertApplication(authenticatePayload, data.applicationId);
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = tenantWhere(authenticatePayload, { applicationId: data.applicationId, name: data.name });
    const existing = await models.channel.findOne({ where });
    if (existing) {
      return existing;
    }
    return models.channel.create({
      tenantId,
      applicationId: data.applicationId,
      name: data.name,
      description: data.description || null
    });
  };

  const save = async (authenticatePayload, data) => {
    if (!data.id) {
      throw new Error('缺少 Channel ID');
    }
    const record = await models.channel.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('Channel 不存在');
    }
    if (data.name !== undefined) {
      if (!data.name) {
        throw new Error('Channel 名称不能为空');
      }
      const conflict = await models.channel.findOne({
        where: tenantWhere(authenticatePayload, {
          applicationId: record.applicationId,
          name: data.name,
          id: { [Op.ne]: record.id }
        })
      });
      if (conflict) {
        throw new Error('同应用下 Channel 名称已存在');
      }
      record.name = data.name;
    }
    if (data.description !== undefined) {
      record.description = data.description;
    }
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id }) => {
    if (!id) {
      throw new Error('缺少 Channel ID');
    }
    await models.channel.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    return {};
  };

  const detail = async (authenticatePayload, { id }) => {
    if (!id) {
      throw new Error('缺少 Channel ID');
    }
    const record = await models.channel.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('Channel 不存在');
    }
    return record;
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.applicationId != null && params.applicationId !== '') {
      where.applicationId = params.applicationId;
    }
    if (params.name) {
      where.name = { [Op.like]: `%${params.name}%` };
    }
    const { count, rows } = await models.channel.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  fastify[options.name].services.channel = { create, save, remove, detail, list };
});
