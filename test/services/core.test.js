'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

const makeHttpClient = (statusCode = 200, headers = {}) => ({
  inject: async request => ({ statusCode, headers, body: 'ok' })
});

describe('核心链路：发送 → 扇出 → 投递', () => {
  let fastify;
  let app;
  let endpoint;

  beforeEach(async () => {
    fastify = await buildApp({ httpClient: makeHttpClient(200) });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: '核心应用', uid: 'core_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: '目标端点',
        url: 'https://example.com/hook',
        eventTypes: ['user.signup'],
        secret: 'whsec_' + Buffer.from('test-secret').toString('base64')
      }
    );
  });

  afterEach(async () => {
    await fastify.close();
  });

  it('消息扇出到匹配端点并创建 attempt', async () => {
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { id: 'u1' } }
    );
    expect(result.endpoints).to.equal(1);
    const attempts = await fastify.webhook.models.attempt.findAll({
      where: { messageId: result.id }
    });
    expect(attempts).to.have.length(1);
    expect(attempts[0].status).to.equal('pending');
  });

  it('事件类型不匹配的端点不投递', async () => {
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.login', payload: {} }
    );
    expect(result.endpoints).to.equal(0);
  });

  it('投递成功后 attempt 与 message 状态更新', async () => {
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { id: 'u1' } }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(true);

    const updated = await fastify.webhook.models.attempt.findByPk(attempts[0].id);
    expect(updated.status).to.equal('success');
    expect(updated.responseStatus).to.equal(200);
    const message = await fastify.webhook.models.message.findByPk(result.id);
    expect(message.status).to.equal('success');
  });

  it('出站请求携带标准签名头', async () => {
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { id: 'u1' } }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const msg = await fastify.webhook.models.message.findByPk(result.id);
    const ep = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
    const request = await fastify.webhook.services.delivery.buildRequest(attempts[0], msg, ep, null);
    expect(request.headers['webhook-id']).to.exist;
    expect(request.headers['webhook-timestamp']).to.exist;
    expect(request.headers['webhook-signature']).to.match(/^v1,/);
  });

  it('失败后进入 retrying 并计算下次重试时间', async () => {
    // 重新构建失败客户端的 app
    await fastify.close();
    fastify = await buildApp({ httpClient: makeHttpClient(500) });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: '失败应用', uid: 'fail_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id), name: '失败端点', url: 'https://example.com/hook',
        secret: 'whsec_' + Buffer.from('secret').toString('base64')
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(false);
    expect(dispatchResult.retrying).to.equal(true);
    const updated = await fastify.webhook.models.attempt.findByPk(attempts[0].id);
    expect(updated.status).to.equal('retrying');
    expect(updated.nextAttemptAt).to.exist;
    expect(updated.retryCount).to.equal(1);
  });

  it('幂等键在 12 小时内返回同一结果', async () => {
    const payload = { applicationId: String(app.id), type: 'user.signup', payload: { id: 'idem' } };
    const first = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' }, payload, { idempotencyKey: 'key-123', idempotencyEndpoint: 'message.create' }
    );
    const second = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' }, payload, { idempotencyKey: 'key-123', idempotencyEndpoint: 'message.create' }
    );
    expect(second.id).to.equal(first.id);
    expect(second.idempotent).to.equal(true);
  });

  it('不同内容复用同一幂等键被拒绝', async () => {
    await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { id: 'a' } },
      { idempotencyKey: 'key-456', idempotencyEndpoint: 'message.create' }
    );
    try {
      await fastify.webhook.services.message.create(
        { tenantId: 'tenant_test' },
        { applicationId: String(app.id), type: 'user.signup', payload: { id: 'b' } },
        { idempotencyKey: 'key-456', idempotencyEndpoint: 'message.create' }
      );
      expect.fail('应该抛出错误');
    } catch (error) {
      expect(error.message).to.include('不同的请求内容');
    }
  });

  it('变换改写为私网 URL 时投递被 SSRF 拒绝', async () => {
    await fastify.webhook.services.transform.save(
      { tenantId: 'tenant_test' },
      {
        endpointId: endpoint.id,
        enabled: true,
        code: "function handler(webhook) { webhook.url = 'http://127.0.0.1/evil'; return webhook; }"
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(false);
    expect(dispatchResult.retrying).to.equal(true);
    const updated = await fastify.webhook.models.attempt.findByPk(attempts[0].id);
    expect(updated.error).to.match(/SSRF|私网/);
  });

  it('多实例抢占：已 sending 的 attempt 不会被二次 dispatch', async () => {
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    await attempts[0].update({ status: 'sending' });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.skipped).to.equal(true);
  });

  it('Delivery Control abort-message 立即终止重试', async () => {
    await fastify.close();
    fastify = await buildApp({
      httpClient: { inject: async () => ({ statusCode: 500, headers: { 'webhook-delivery': 'abort-message' }, body: '' }) }
    });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'abort应用', uid: 'abort_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), name: 'abort端点', url: 'https://example.com/hook', secret: 'whsec_' + Buffer.from('s').toString('base64') }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.aborted).to.equal(true);
    const updated = await fastify.webhook.models.attempt.findByPk(attempts[0].id);
    expect(updated.status).to.equal('success');
  });
});
