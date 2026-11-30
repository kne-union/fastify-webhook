'use strict';

/**
 * 参考成熟 webhook 平台 e2e 测试覆盖的关键运维场景：
 * 端点自动禁用、运营事件通知、失败批量恢复、缺失消息补发。
 */

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

const TENANT = 'tenant_integration';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('运维场景：自动禁用 / 运营事件 / 批量恢复', () => {
  let fastify;
  let application;
  let endpoint;
  let requests;

  beforeEach(async () => {
    requests = [];
    fastify = await buildApp({
      httpClient: {
        inject: async request => {
          requests.push(request);
          return { statusCode: 200, headers: {}, body: 'ok' };
        }
      }
    });
    application = await fastify.webhook.services.application.create(
      { tenantId: TENANT },
      { name: '集成应用', uid: 'integration_app' }
    );
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: TENANT },
      {
        applicationId: String(application.id),
        name: '集成端点',
        url: 'https://example.com/hook',
        eventTypes: ['user.signup'],
        secret: 'whsec_' + Buffer.from('integration-secret').toString('base64')
      }
    );
  });

  afterEach(async () => {
    await fastify.close();
  });

  describe('端点自动禁用', () => {
    it('首次失败只记录计数，不禁用', async () => {
      const disabled = await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      expect(disabled).to.equal(false);
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      expect(record.status).to.equal('active');
      expect(record.failureCount).to.equal(1);
    });

    it('24 小时内多次失败且首尾间隔超过 12 小时后自动禁用', async () => {
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      record.firstFailureAt = new Date(Date.now() - 13 * HOUR);
      record.failureCount = 2;
      await record.save();

      const disabled = await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      expect(disabled).to.equal(true);

      const updated = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      expect(updated.status).to.equal('disabled');
      expect(updated.disabledReason).to.include('自动禁用');
    });

    it('首尾间隔不足 12 小时不禁用', async () => {
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      record.firstFailureAt = new Date(Date.now() - 6 * HOUR);
      record.failureCount = 5;
      await record.save();

      const disabled = await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      expect(disabled).to.equal(false);
      expect((await fastify.webhook.models.endpoint.findByPk(endpoint.id)).status).to.equal('active');
    });

    it('首次失败超过 5 天不禁用', async () => {
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      record.firstFailureAt = new Date(Date.now() - 6 * DAY);
      record.failureCount = 5;
      await record.save();

      const disabled = await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      expect(disabled).to.equal(false);
    });

    it('环境关闭自动禁用时不禁用', async () => {
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      record.firstFailureAt = new Date(Date.now() - 13 * HOUR);
      record.failureCount = 2;
      await record.save();

      const disabled = await fastify.webhook.services.endpoint.recordFailure(
        TENANT,
        endpoint.id,
        { settings: { autoDisable: false } }
      );
      expect(disabled).to.equal(false);
      expect((await fastify.webhook.models.endpoint.findByPk(endpoint.id)).status).to.equal('active');
    });

    it('成功投递后重置失败计数', async () => {
      await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      await fastify.webhook.services.endpoint.resetFailure(endpoint.id);
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      expect(record.failureCount).to.equal(0);
      expect(record.firstFailureAt).to.equal(null);
    });
  });

  describe('运营事件订阅', () => {
    it('订阅后收到匹配事件的签名通知', async () => {
      await fastify.webhook.services.operational.subscribe(
        { tenantId: TENANT },
        { url: 'https://ops.example.com/hook', eventTypes: ['endpoint.disabled'] }
      );
      const result = await fastify.webhook.services.operational.emit(
        { tenantId: TENANT },
        'endpoint.disabled',
        { endpointId: endpoint.id }
      );
      expect(result.sent).to.equal(1);
      expect(requests).to.have.length(1);
      expect(requests[0].url).to.equal('https://ops.example.com/hook');
      expect(requests[0].headers['webhook-signature']).to.match(/^v1,/);
      expect(JSON.parse(requests[0].payload).event).to.equal('endpoint.disabled');
    });

    it('未订阅该事件类型时不发送', async () => {
      await fastify.webhook.services.operational.subscribe(
        { tenantId: TENANT },
        { url: 'https://ops.example.com/hook', eventTypes: ['application.created'] }
      );
      const result = await fastify.webhook.services.operational.emit(
        { tenantId: TENANT },
        'endpoint.disabled',
        { endpointId: endpoint.id }
      );
      expect(result.skipped).to.equal(true);
      expect(requests).to.have.length(0);
    });

    it('未知事件类型被忽略', async () => {
      const result = await fastify.webhook.services.operational.emit(
        { tenantId: TENANT },
        'unknown.event',
        {}
      );
      expect(result.skipped).to.equal(true);
    });

    it('自动禁用时向订阅方推送 endpoint.disabled', async () => {
      await fastify.webhook.services.operational.subscribe(
        { tenantId: TENANT },
        { url: 'https://ops.example.com/hook', eventTypes: ['endpoint.disabled'] }
      );
      const record = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
      record.firstFailureAt = new Date(Date.now() - 13 * HOUR);
      record.failureCount = 2;
      await record.save();

      await fastify.webhook.services.endpoint.recordFailure(TENANT, endpoint.id, {});
      expect(requests).to.have.length(1);
    });
  });

  describe('批量恢复与补发', () => {
    it('recoverFailed 将失败消息与 attempt 重置为待投递', async () => {
      const message = await fastify.webhook.models.message.create({
        tenantId: TENANT,
        applicationId: String(application.id),
        eventId: 'evt_recover',
        type: 'user.signup',
        status: 'failed',
        payload: { id: 'u_recover' }
      });
      await fastify.webhook.models.attempt.create({
        tenantId: TENANT,
        messageId: message.id,
        endpointId: endpoint.id,
        status: 'failed',
        retryCount: 3,
        error: '模拟失败'
      });

      const result = await fastify.webhook.services.attempt.recoverFailed(
        { tenantId: TENANT },
        { applicationId: String(application.id) }
      );
      expect(result.recovered).to.equal(1);
      expect((await fastify.webhook.models.message.findByPk(message.id)).status).to.equal('pending');
      const attempt = await fastify.webhook.models.attempt.findOne({ where: { messageId: message.id } });
      expect(attempt.status).to.equal('pending');
      expect(attempt.retryCount).to.equal(0);
      expect(attempt.error).to.equal(null);
    });

    it('recoverFailed 按起始时间过滤', async () => {
      const message = await fastify.webhook.models.message.create({
        tenantId: TENANT,
        applicationId: String(application.id),
        eventId: 'evt_old',
        type: 'user.signup',
        status: 'failed',
        payload: {},
        createdAt: new Date(Date.now() - 10 * DAY)
      });
      await fastify.webhook.models.attempt.create({
        tenantId: TENANT,
        messageId: message.id,
        endpointId: endpoint.id,
        status: 'failed'
      });

      const result = await fastify.webhook.services.attempt.recoverFailed(
        { tenantId: TENANT },
        { startTime: new Date(Date.now() - DAY).toISOString() }
      );
      expect(result.messages).to.equal(0);
    });

    it('replayMissing 为无 attempt 的成功消息补建投递', async () => {
      const message = await fastify.webhook.models.message.create({
        tenantId: TENANT,
        applicationId: String(application.id),
        eventId: 'evt_missing',
        type: 'user.signup',
        status: 'success',
        payload: { id: 'u_missing' }
      });
      const result = await fastify.webhook.services.attempt.replayMissing(
        { tenantId: TENANT },
        { applicationId: String(application.id) }
      );
      expect(result.replayed).to.equal(1);
      const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: message.id } });
      expect(attempts).to.have.length(1);
      expect(attempts[0].status).to.equal('pending');
    });

    it('replayMissing 跳过已有 attempt 的消息', async () => {
      const message = await fastify.webhook.models.message.create({
        tenantId: TENANT,
        applicationId: String(application.id),
        eventId: 'evt_existing',
        type: 'user.signup',
        status: 'success',
        payload: {}
      });
      await fastify.webhook.models.attempt.create({
        tenantId: TENANT,
        messageId: message.id,
        endpointId: endpoint.id,
        status: 'success'
      });
      const result = await fastify.webhook.services.attempt.replayMissing(
        { tenantId: TENANT },
        { applicationId: String(application.id) }
      );
      expect(result.replayed).to.equal(0);
    });
  });
});
