'use strict';

const fp = require('fastify-plugin');
const { DEFAULT_PAYLOAD_RETENTION_DAYS } = require('../constants');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, Op } = ctx;

  /** 清理超出保留期的 message payload 与过期记录 */
  const cleanup = async () => {
    const now = new Date();
    const defaultCutoff = new Date(now.getTime() - (options.payloadRetentionDays || DEFAULT_PAYLOAD_RETENTION_DAYS) * 24 * 60 * 60 * 1000);

    // 单条自定义保留期：逐条判断（自定义保留期的记录数量通常有限）
    const customRecords = await models.message.findAll({
      where: { payloadRetentionPeriod: { [Op.ne]: null }, payload: { [Op.ne]: null } },
      attributes: ['id', 'createdAt', 'payloadRetentionPeriod']
    });
    let purged = 0;
    for (const record of customRecords) {
      const cutoff = new Date(now.getTime() - Number(record.payloadRetentionPeriod) * 24 * 60 * 60 * 1000);
      if (new Date(record.createdAt) < cutoff) {
        await models.message.update({ payload: null, rawBody: null }, { where: { id: record.id } });
        purged++;
      }
    }

    // 默认保留期
    const [defaultPurged] = await models.message.update(
      { payload: null, rawBody: null },
      {
        where: {
          payloadRetentionPeriod: { [Op.or]: [{ [Op.is]: null }, DEFAULT_PAYLOAD_RETENTION_DAYS] },
          createdAt: { [Op.lt]: defaultCutoff },
          payload: { [Op.ne]: null }
        }
      }
    );

    // 过期幂等记录 / inbox / portal 会话
    // 唯一索引带 `deleted_at IS NULL` 条件，软删记录不再占用幂等键，无需硬删
    await models.idempotency.destroy({ where: { expiresAt: { [Op.lt]: now } } });
    await models.appPortalSession.destroy({ where: { expiresAt: { [Op.lt]: now } } });

    return { purged: purged + defaultPurged };
  };

  let timer = null;
  const start = () => {
    if (timer || !options.retentionInterval) return;
    timer = setInterval(() => {
      cleanup().catch(error => fastify.log?.error?.({ err: error }, 'retention cleanup failed'));
    }, options.retentionInterval);
    timer.unref?.();
  };
  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  fastify.addHook('onReady', start);
  fastify.addHook('onClose', stop);

  fastify[options.name].services.retention = { cleanup, start, stop };
});
