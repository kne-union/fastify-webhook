'use strict';

const fp = require('fastify-plugin');
const dns = require('node:dns/promises');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere } = ctx;

  const cnameTargetFor = service => `${service}.${options.domainBase || 'webhook.example.com'}`;

  const create = async (authenticatePayload, data) => {
    if (!data.domain || !data.service) {
      throw new Error('domain 与 service 不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    return models.customDomain.create({
      tenantId,
      service: data.service,
      domain: data.domain,
      region: data.region,
      cnameTarget: cnameTargetFor(data.service),
      status: 'pending',
      tlsStatus: 'pending'
    });
  };

  /** 验证 CNAME 是否指向目标；验证通过后触发 TLS 签发流程 */
  const verify = async (authenticatePayload, { id }) => {
    const record = await models.customDomain.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('自定义域名不存在');
    }
    let resolved = [];
    try {
      resolved = await dns.resolveCname(record.domain);
    } catch {
      try {
        resolved = await dns.resolve4(record.domain);
      } catch {
        resolved = [];
      }
    }
    const matched = resolved.some(item => String(item).toLowerCase() === String(record.cnameTarget).toLowerCase());
    if (matched) {
      record.status = 'verified';
      // TLS 证书签发交由部署层 ACME 完成，此处仅置为 pending/issued 状态
      record.tlsStatus = options.autoIssueTls === false ? 'pending' : 'issued';
    } else {
      record.status = 'failed';
      record.tlsStatus = 'pending';
    }
    await record.save();
    return {
      ...record.get({ plain: true }),
      resolved,
      expected: record.cnameTarget
    };
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const { count, rows } = await models.customDomain.findAndCountAll({ where: tenantWhere(authenticatePayload), offset, limit });
    return { pageData: rows, totalCount: count };
  };

  const remove = async (authenticatePayload, { id }) => {
    await models.customDomain.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    return {};
  };

  /** 按 service + domain 查找生效配置：租户记录优先，缺失回退全局 */
  const resolve = async (service, domain, authenticatePayload = null) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (tenantId !== '') {
      const tenantRecord = await models.customDomain.findOne({
        where: { tenantId, service, domain, status: 'verified' }
      });
      if (tenantRecord) {
        return tenantRecord;
      }
    }
    return models.customDomain.findOne({ where: { tenantId: '', service, domain, status: 'verified' } });
  };

  fastify[options.name].services.customDomain = { create, verify, list, remove, resolve, cnameTargetFor };
});
