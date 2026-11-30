'use strict';

const fp = require('fastify-plugin');
const { safeEqual } = require('../utils/signature');

const LEASE_DURATION = 60 * 1000; // 60 秒租约

/** Snowflake / BIGINT offset 不能走 Number（会丢精度），统一用十进制字符串 + BigInt 比较 */
const toOffset = value => {
  if (value == null || value === '') {
    return '0';
  }
  const text = String(value).trim();
  return /^-?\d+$/.test(text) ? text : '0';
};

const compareOffset = (left, right) => {
  const a = BigInt(toOffset(left));
  const b = BigInt(toOffset(right));
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const minOffset = (left, right) => (compareOffset(left, right) <= 0 ? toOffset(left) : toOffset(right));

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, Op, services } = ctx;

  /** 创建 Polling 端点凭证，返回 URL 与 API Key（仅此一次明文） */
  const createCredentials = async (authenticatePayload, endpointId) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    // 必须先确认端点属于当前租户，否则可为别的租户端点签发凭证（跨租户绑定）
    const endpoint = await models.endpoint.findOne({ where: { tenantId, id: endpointId } });
    if (!endpoint) {
      const error = new Error('端点不存在');
      error.statusCode = 404;
      throw error;
    }
    if (endpoint.kind !== 'polling') {
      const error = new Error('仅 polling 端点可签发凭证');
      error.statusCode = 400;
      throw error;
    }
    const urlToken = utils.generateToken();
    const apiKey = utils.generateToken();
    // 唯一索引只覆盖 deleted_at IS NULL，软删旧凭证即可让出键位并让旧 token 立即失效
    await models.pollingEndpoint.destroy({ where: { tenantId, endpointId } });
    await models.pollingEndpoint.create({
      tenantId,
      endpointId,
      tokenHash: utils.hashToken(urlToken),
      apiKeyHash: utils.hashToken(apiKey),
      status: 'active'
    });
    return {
      url: `${options.publicPrefix || '/api/v1/webhook'}/polling/${urlToken}`,
      apiKey
    };
  };

  /** consumer 拉取消息：带 offset 与租约，租约过期前未提交会重复返回 */
  const consume = async ({ token, apiKey, consumerId, batchSize = 100 }) => {
    const credentials = await models.pollingEndpoint.findOne({ where: { tokenHash: utils.hashToken(token), status: 'active' } });
    if (!credentials || !safeEqual(credentials.apiKeyHash, utils.hashToken(apiKey || ''))) {
      const error = new Error('Polling 凭证无效');
      error.statusCode = 401;
      throw error;
    }
    if (!consumerId) {
      const error = new Error('consumerId 不能为空');
      error.statusCode = 400;
      throw error;
    }

    let consumer = await models.pollingConsumer.findOne({
      where: { tenantId: credentials.tenantId, endpointId: credentials.endpointId, consumerId }
    });
    if (!consumer) {
      consumer = await models.pollingConsumer.create({
        tenantId: credentials.tenantId,
        endpointId: credentials.endpointId,
        consumerId,
        offset: 0,
        leaseExpiresAt: new Date(),
        leaseOffset: 0
      });
    }

    const now = new Date();
    const leaseExpired = !consumer.leaseExpiresAt || new Date(consumer.leaseExpiresAt) <= now;
    const fromOffset = toOffset(leaseExpired ? consumer.offset : consumer.leaseOffset);
    if (leaseExpired) {
      consumer.leaseOffset = toOffset(consumer.offset);
    }

    const attempts = await models.attempt.findAll({
      where: {
        tenantId: credentials.tenantId,
        endpointId: credentials.endpointId,
        status: { [Op.in]: ['pending', 'retrying', 'sending'] },
        id: { [Op.gt]: fromOffset }
      },
      order: [['id', 'ASC']],
      limit: Math.min(Number(batchSize) || 100, 1000)
    });

    const maxOffset = attempts.length ? toOffset(attempts[attempts.length - 1].id) : fromOffset;
    consumer.leaseOffset = maxOffset;
    consumer.leaseExpiresAt = new Date(Date.now() + LEASE_DURATION);
    await consumer.save();

    return {
      messages: attempts.map(attempt => ({
        offset: toOffset(attempt.id),
        attemptId: String(attempt.id),
        webhookId: attempt.webhookId,
        body: attempt.requestBody,
        headers: attempt.requestHeaders,
        retryCount: attempt.retryCount
      })),
      offset: toOffset(consumer.offset),
      nextOffset: maxOffset
    };
  };

  /** 提交 offset：确认消费成功 */
  const commit = async ({ token, apiKey, consumerId, offset }) => {
    const credentials = await models.pollingEndpoint.findOne({ where: { tokenHash: utils.hashToken(token), status: 'active' } });
    if (!credentials || !safeEqual(credentials.apiKeyHash, utils.hashToken(apiKey || ''))) {
      const error = new Error('Polling 凭证无效');
      error.statusCode = 401;
      throw error;
    }
    const consumer = await models.pollingConsumer.findOne({
      where: { tenantId: credentials.tenantId, endpointId: credentials.endpointId, consumerId }
    });
    if (!consumer) {
      const error = new Error('consumer 不存在');
      error.statusCode = 404;
      throw error;
    }
    const previousOffset = toOffset(consumer.offset);
    const target = minOffset(offset, consumer.leaseOffset);
    if (compareOffset(target, previousOffset) > 0) {
      // 必须用提交前的 previousOffset 过滤，否则 offset 已推进后查不到本批 attempt
      const attempts = await models.attempt.findAll({
        where: {
          tenantId: credentials.tenantId,
          endpointId: credentials.endpointId,
          id: { [Op.gt]: previousOffset, [Op.lte]: target }
        }
      });
      for (const attempt of attempts) {
        attempt.status = 'success';
        attempt.responseStatus = 200;
        attempt.responseBody = 'acked by polling consumer';
        attempt.endAt = new Date();
        await attempt.save();
      }
      // 一批可能跨多条消息，必须逐条汇总，否则除首条外消息会永远停在 pending/sending
      const messageIds = [...new Set(attempts.map(item => item.messageId).filter(Boolean))];
      for (const messageId of messageIds) {
        await services.delivery.finalizeMessage(credentials.tenantId, messageId);
      }
      consumer.offset = target;
      await consumer.save();
    }
    consumer.leaseExpiresAt = new Date();
    await consumer.save();
    return { offset: toOffset(consumer.offset) };
  };

  /**
   * 回退 consumer offset 以便重放。
   * 将 (target, previousOffset] 内已 success 的 attempt 复位为 pending，并校正消息状态。
   */
  const seek = async ({ token, apiKey, consumerId, offset }) => {
    const credentials = await models.pollingEndpoint.findOne({ where: { tokenHash: utils.hashToken(token), status: 'active' } });
    if (!credentials || !safeEqual(credentials.apiKeyHash, utils.hashToken(apiKey || ''))) {
      const error = new Error('Polling 凭证无效');
      error.statusCode = 401;
      throw error;
    }
    if (!consumerId) {
      const error = new Error('consumerId 不能为空');
      error.statusCode = 400;
      throw error;
    }
    if (offset == null || offset === '') {
      const error = new Error('offset 不能为空');
      error.statusCode = 400;
      throw error;
    }
    const consumer = await models.pollingConsumer.findOne({
      where: { tenantId: credentials.tenantId, endpointId: credentials.endpointId, consumerId }
    });
    if (!consumer) {
      const error = new Error('consumer 不存在');
      error.statusCode = 404;
      throw error;
    }

    const previousOffset = toOffset(consumer.offset);
    const target = toOffset(offset);
    let reset = 0;

    if (compareOffset(previousOffset, target) > 0) {
      const attempts = await models.attempt.findAll({
        where: {
          tenantId: credentials.tenantId,
          endpointId: credentials.endpointId,
          status: 'success',
          id: { [Op.gt]: target, [Op.lte]: previousOffset }
        }
      });
      for (const attempt of attempts) {
        attempt.status = 'pending';
        attempt.responseStatus = null;
        attempt.responseBody = null;
        attempt.responseHeaders = {};
        attempt.endAt = null;
        await attempt.save();
        reset += 1;
      }
      const messageIds = [...new Set(attempts.map(item => item.messageId).filter(Boolean))];
      for (const messageId of messageIds) {
        const message = await models.message.findByPk(messageId);
        if (message && message.status === 'success') {
          message.status = 'pending';
          await message.save();
        }
        await services.delivery.finalizeMessage(credentials.tenantId, messageId);
      }
    }

    consumer.offset = target;
    consumer.leaseOffset = target;
    consumer.leaseExpiresAt = new Date();
    await consumer.save();
    return { offset: toOffset(consumer.offset), reset, previousOffset };
  };

  fastify[options.name].services.polling = { createCredentials, consume, commit, seek };
});
