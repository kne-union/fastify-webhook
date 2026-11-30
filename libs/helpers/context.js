'use strict';

const fp = require('fastify-plugin');

/**
 * 所有 service 共享的上下文：从 fastify.webhook 命名空间取出 models、utils、options。
 * 用 fastify-plugin 包装以避免 namespace  encapsulation 导致重复实例。
 */
module.exports = fp(async (fastify, options) => {
  const ns = fastify[options.name];
  const { Op, Sequelize } = fastify.sequelize.Sequelize;
  // 工具函数是纯函数，直接引入以避免依赖 autoload 注册顺序
  const utils = Object.assign(
    {},
    require('../utils/signature'),
    require('../utils/common'),
    require('../utils/outbound'),
    require('../utils/outbound-auth')
  );

  const context = {
    fastify,
    options,
    Op,
    Sequelize,
    utils,
    get models() {
      return ns.models;
    },
    get services() {
      return ns.services;
    },
    /** 依据租户标识过滤 where 条件；缺省 tenantId 为空串，表示全局作用域 */
    tenantWhere(authenticatePayload, extra = {}, { includeGlobal = false } = {}) {
      const tenantId = context.utils.resolveTenantId(authenticatePayload);
      if (includeGlobal && tenantId !== '') {
        return Object.assign({}, extra, { tenantId: { [Op.in]: [tenantId, ''] } });
      }
      return Object.assign({}, extra, { tenantId });
    },
    /** 分页参数解析 */
    pageParams(params = {}) {
      const currentPage = Math.max(1, Number(params.currentPage) || 1);
      const perPage = Math.min(500, Math.max(1, Number(params.perPage) || 10));
      return { currentPage, perPage, offset: (currentPage - 1) * perPage, limit: perPage };
    }
  };

  // namespace 会预先把 context 置为 {}，这里直接覆盖为真实上下文
  ns.context = context;
});
