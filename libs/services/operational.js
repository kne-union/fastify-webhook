'use strict';

const fp = require('fastify-plugin');
const { generateId } = require('../utils/common');
const { signHeaders, generateSecret } = require('../utils/signature');
const { OPERATIONAL_EVENTS } = require('../constants');
const { createKeyedLock, withMergeLock } = require('../utils/merge-lock');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, tenantWhere } = ctx;
  const withHeaderLock = createKeyedLock();

  const maskSecret = secret => (secret ? `${String(secret).slice(0, 9)}***` : secret);

  const decorate = record => {
    if (!record) return record;
    const plain = record.get ? record.get({ plain: true }) : Object.assign({}, record);
    plain.secret = maskSecret(plain.secret);
    return plain;
  };

  /** 向租户订阅的运营 webhook 发送事件（复用标准出站签名） */
  const emit = async (authenticatePayload, event, payload) => {
    if (!OPERATIONAL_EVENTS.includes(event)) {
      return { skipped: true, reason: 'unknown event' };
    }
    const allSubscriptions = await models.operationalSubscription.findAll({
      where: tenantWhere(authenticatePayload, { status: 'active' }, { includeGlobal: true })
    });
    const subscriptions = allSubscriptions.filter(item => {
      const eventTypes = item.eventTypes || [];
      return eventTypes.length === 0 || eventTypes.includes(event);
    });
    if (!subscriptions.length) {
      return { skipped: true, reason: 'no subscription' };
    }

    const rawBody = JSON.stringify({ event, payload, webhookId: generateId('evt') });
    const results = [];
    for (const subscription of subscriptions) {
      const headers = Object.assign({ 'content-type': 'application/json' }, subscription.headers || {}, signHeaders({ id: generateId('evt'), timestamp: Math.floor(Date.now() / 1000), rawBody, secret: subscription.secret }));
      try {
        const response = await utils.sendHttp({ method: 'POST', url: subscription.url, headers, body: rawBody }, { httpClient: options.httpClient, allowPrivateUrl: options.allowPrivateUrl });
        results.push({ url: subscription.url, status: response.status });
      } catch (error) {
        results.push({ url: subscription.url, error: error.message });
      }
    }
    return { sent: results.length, results };
  };

  const subscribe = async (authenticatePayload, data) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.url) {
      throw new Error('运营 webhook URL 不能为空');
    }
    utils.assertOutboundUrl(data.url, { allowPrivateUrl: options.allowPrivateUrl });
    const record = await models.operationalSubscription.create({
      tenantId,
      url: data.url,
      eventTypes: data.eventTypes || [],
      headers: data.headers && typeof data.headers === 'object' ? data.headers : {},
      secret: data.secret || generateSecret(),
      status: data.status || 'active'
    });
    // 订阅响应是拿到运营 webhook 密钥明文的唯一时机，后续列表/详情统一脱敏
    return { ...decorate(record), secret: record.secret };
  };

  const detail = async (authenticatePayload, { id }) => {
    const record = await models.operationalSubscription.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('运营 webhook 订阅不存在');
    }
    return decorate(record);
  };

  const save = async (authenticatePayload, data = {}) => {
    if (!data.id) {
      throw new Error('缺少订阅 ID');
    }
    const record = await models.operationalSubscription.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('运营 webhook 订阅不存在');
    }
    if (data.url != null) {
      utils.assertOutboundUrl(data.url, { allowPrivateUrl: options.allowPrivateUrl });
      record.url = data.url;
    }
    if (data.eventTypes != null) {
      record.eventTypes = data.eventTypes;
      record.changed('eventTypes', true);
    }
    if (data.status != null) {
      record.status = data.status;
    }
    if (data.headers != null && typeof data.headers === 'object' && !Array.isArray(data.headers)) {
      record.headers = data.headers;
      record.changed('headers', true);
    }
    await record.save();
    return decorate(record);
  };

  const remove = async (authenticatePayload, { id }) => {
    if (!id) {
      throw new Error('缺少订阅 ID');
    }
    const count = await models.operationalSubscription.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    if (!count) {
      throw new Error('运营 webhook 订阅不存在');
    }
    return {};
  };

  const rotateSecret = async (authenticatePayload, { id }) => {
    const record = await models.operationalSubscription.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('运营 webhook 订阅不存在');
    }
    const secret = generateSecret();
    record.secret = secret;
    await record.save();
    return { id: record.id, secret };
  };

  const saveHeaders = async (authenticatePayload, { id, headers, mode = 'merge' } = {}) => {
    if (!id) {
      throw new Error('缺少订阅 ID');
    }
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      throw new Error('headers 必须是对象');
    }
    const sequelize = fastify.sequelize.instance;
    return withMergeLock({
      sequelize,
      withProcessLock: runner => withHeaderLock(id, runner),
      loadRecord: async queryOptions => {
        const record = await models.operationalSubscription.findOne(Object.assign({ where: tenantWhere(authenticatePayload, { id }) }, queryOptions));
        if (!record) {
          throw new Error('运营 webhook 订阅不存在');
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

  const list = async authenticatePayload => {
    const rows = await models.operationalSubscription.findAll({
      where: tenantWhere(authenticatePayload, {}, { includeGlobal: true }),
      order: [['createdAt', 'DESC']]
    });
    return rows.map(decorate);
  };

  fastify[options.name].services.operational = {
    emit,
    subscribe,
    detail,
    save,
    remove,
    rotateSecret,
    saveHeaders,
    list
  };
});
