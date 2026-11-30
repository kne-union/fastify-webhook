'use strict';

const fp = require('fastify-plugin');

/**
 * 汇总 SQL group by 结果。
 * 概览展示「窗口内对象的当前状态分布」（含 aborted：无匹配端点）。
 */
const countByStatus = rows => {
  const byStatus = {};
  let total = 0;
  rows.forEach(row => {
    const status = row.status || 'pending';
    const value = Number(row.count) || 0;
    if (value > 0) {
      byStatus[status] = (byStatus[status] || 0) + value;
    }
    total += value;
  });
  return { byStatus, total };
};

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, tenantWhere, Op, Sequelize } = ctx;

  /** 投递尝试按状态计数；applicationId / endpointId 过滤 */
  const queryAttemptStatus = async ({ tenantId, startTime, endTime, applicationId, endpointId }) => {
    const attemptTable = models.attempt.getTableName();
    const messageTable = models.message.getTableName();
    const replacements = {
      tenantId: tenantId == null ? '' : String(tenantId),
      startTime,
      endTime
    };
    let extraFilter = '';
    if (applicationId != null && applicationId !== '') {
      extraFilter += ' AND m.application_id = :applicationId';
      replacements.applicationId = applicationId;
    }
    if (endpointId != null && endpointId !== '') {
      extraFilter += ' AND a.endpoint_id = :endpointId';
      replacements.endpointId = endpointId;
    }
    return models.attempt.sequelize.query(
      `SELECT a.status AS status, COUNT(*) AS count
         FROM ${attemptTable} AS a
         INNER JOIN ${messageTable} AS m ON m.id = a.message_id
        WHERE a.tenant_id = :tenantId
          AND a.created_at >= :startTime
          AND a.created_at <= :endTime
          AND a.deleted_at IS NULL
          AND m.deleted_at IS NULL
          ${extraFilter}
        GROUP BY a.status`,
      { replacements, type: Sequelize.QueryTypes.SELECT }
    );
  };

  const overview = async (authenticatePayload, params = {}) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const endTime = params.endTime ? new Date(params.endTime) : new Date();
    const startTime = params.startTime ? new Date(params.startTime) : new Date(endTime.getTime() - 24 * 60 * 60 * 1000);
    const endpointScoped = params.endpointId != null && params.endpointId !== '';

    // 端点级：消息侧只统计命中该端点 attempt 的消息
    let messageWhere = tenantWhere(authenticatePayload);
    if (params.applicationId) {
      messageWhere.applicationId = params.applicationId;
    }
    messageWhere.createdAt = { [Op.gte]: startTime, [Op.lte]: endTime };
    if (endpointScoped) {
      const attemptRowsForMsgs = await models.attempt.findAll({
        where: Object.assign(tenantWhere(authenticatePayload, { endpointId: params.endpointId }), {
          createdAt: { [Op.gte]: startTime, [Op.lte]: endTime }
        }),
        attributes: ['messageId'],
        raw: true
      });
      const messageIds = [...new Set(attemptRowsForMsgs.map(item => item.messageId))];
      messageWhere.id = { [Op.in]: messageIds.length ? messageIds : [-1] };
    }

    const [messageRows, attemptRows] = await Promise.all([
      models.message.findAll({
        where: messageWhere,
        attributes: ['status', [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']],
        group: ['status'],
        raw: true
      }),
      queryAttemptStatus({
        tenantId,
        startTime,
        endTime,
        applicationId: params.applicationId,
        endpointId: params.endpointId
      })
    ]);
    const messageStats = countByStatus(messageRows);
    const attemptStats = countByStatus(attemptRows);

    const eventRows = await models.message.findAll({
      where: messageWhere,
      attributes: ['type', [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']],
      group: ['type'],
      order: [[Sequelize.fn('COUNT', Sequelize.col('id')), 'DESC']],
      limit: 6,
      raw: true
    });
    const eventRank = eventRows.map(row => ({
      key: row.type,
      label: row.type,
      value: Number(row.count) || 0
    }));

    const endpointWhere = tenantWhere(authenticatePayload);
    const applicationWhere = tenantWhere(authenticatePayload);
    if (params.applicationId) {
      endpointWhere.applicationId = params.applicationId;
      applicationWhere.id = params.applicationId;
    }
    if (endpointScoped) {
      endpointWhere.id = params.endpointId;
    }

    const endpoints = await models.endpoint.findAll({
      where: endpointWhere,
      attributes: ['id', 'status'],
      raw: true
    });
    const endpointByStatus = {};
    endpoints.forEach(item => {
      const status = item.status || 'active';
      endpointByStatus[status] = (endpointByStatus[status] || 0) + 1;
    });
    const applicationCount = await models.application.count({ where: applicationWhere });

    const failedMessageWhere = Object.assign({}, messageWhere, { status: 'failed' });
    const failedMessages = await models.message.findAll({
      where: failedMessageWhere,
      order: [['createdAt', 'DESC']],
      limit: 8
    });
    const unhealthyEndpoints = await models.endpoint.findAll({
      where: Object.assign({}, endpointWhere, {
        status: { [Op.ne]: 'active' }
      }),
      order: [['updatedAt', 'DESC']],
      limit: 20
    });

    // retrying 仍在队列里等下一次投递，不算已结束；否则成功率分母被在途重试放大
    const finished = (attemptStats.byStatus.success || 0) + (attemptStats.byStatus.failed || 0);
    const successCount = attemptStats.byStatus.success || 0;

    return {
      startTime,
      endTime,
      messages: messageStats,
      attempts: {
        ...attemptStats,
        finished,
        successCount,
        successRatio: finished > 0 ? successCount / finished : null
      },
      events: { top: eventRank },
      endpoints: {
        total: endpoints.length,
        byStatus: endpointByStatus
      },
      applications: { total: applicationCount },
      attention: {
        failedMessages,
        unhealthyEndpoints
      }
    };
  };

  /** 单端点健康度：复用 overview 的 attempt 聚合，endpointId 必填 */
  const endpointHealth = async (authenticatePayload, params = {}) => {
    if (params.endpointId == null || params.endpointId === '') {
      throw new Error('缺少端点 ID');
    }
    const overviewResult = await overview(authenticatePayload, params);
    return {
      endpointId: params.endpointId,
      startTime: overviewResult.startTime,
      endTime: overviewResult.endTime,
      attempts: overviewResult.attempts
    };
  };

  fastify[options.name].services.stats = { overview, endpointHealth };
});
