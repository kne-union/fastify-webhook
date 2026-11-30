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

  it('claimAttempt 原子抢占：仅一方成功；runDue 先 claim 再投递', async () => {
    let calls = 0;
    await fastify.close();
    fastify = await buildApp({
      httpClient: {
        inject: async () => {
          calls += 1;
          return { statusCode: 200, headers: {}, body: 'ok' };
        }
      }
    });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'claim应用', uid: 'claim_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: 'claim端点',
        url: 'https://example.com/hook',
        secret: 'whsec_' + Buffer.from('s').toString('base64')
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { n: 1 } }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    await attempts[0].update({ nextAttemptAt: new Date(Date.now() - 1000) });

    const first = await fastify.webhook.services.delivery.claimAttempt('tenant_test', attempts[0].id);
    const second = await fastify.webhook.services.delivery.claimAttempt('tenant_test', attempts[0].id);
    expect(first).to.equal(true);
    expect(second).to.equal(false);

    // 已 sending：runDue 不会再取到，也不会二次出站
    calls = 0;
    const dueWhileSending = await fastify.webhook.services.delivery.runDue(10);
    expect(dueWhileSending.results.filter(item => item.success)).to.have.length(0);
    expect(calls).to.equal(0);

    // 复位后 runDue 只投递一次（须 reload：claim 后内存仍是 pending，不 reload 则 status 写不回库）
    await attempts[0].reload();
    await attempts[0].update({ status: 'pending', startAt: null, nextAttemptAt: new Date(Date.now() - 1000) });
    calls = 0;
    const once = await fastify.webhook.services.delivery.runDue(10);
    expect(once.results.some(item => item.success)).to.equal(true);
    expect(calls).to.equal(1);

    // 双路并行 dispatch：只有一方出站
    const result2 = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { n: 2 } }
    );
    const attempts2 = await fastify.webhook.models.attempt.findAll({ where: { messageId: result2.id } });
    calls = 0;
    const [a, b] = await Promise.all([
      fastify.webhook.services.delivery.dispatch('tenant_test', attempts2[0].id),
      fastify.webhook.services.delivery.dispatch('tenant_test', attempts2[0].id)
    ]);
    expect([a, b].filter(item => item.success)).to.have.length(1);
    expect([a, b].filter(item => item.skipped)).to.have.length(1);
    expect(calls).to.equal(1);
  });

  it('kne-oidc 出站：附加 Authorization Bearer，仍保留 HMAC 签名头', async () => {
    const captured = [];
    await fastify.close();
    fastify = await buildApp({
      httpClient: {
        inject: async request => {
          captured.push(request);
          return { statusCode: 200, headers: {}, body: 'ok' };
        }
      },
      getOutboundAccessToken: async ({ resource, scope }) => {
        expect(resource).to.equal('https://app.example.com/api');
        expect(scope).to.equal('api');
        return 'svc-token-xyz';
      }
    });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'oidc应用', uid: 'oidc_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: 'oidc端点',
        url: 'https://app.example.com/api/hooks',
        secret: 'whsec_' + Buffer.from('secret').toString('base64'),
        options: {
          outboundAuth: { type: 'kne-oidc', resource: 'https://app.example.com/api', scope: 'api' }
        }
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: { id: 'u1' } }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(true);
    expect(captured).to.have.length(1);
    expect(captured[0].headers.authorization).to.equal('Bearer svc-token-xyz');
    expect(captured[0].headers['webhook-signature']).to.match(/^v1,/);
    await attempts[0].reload();
    expect(attempts[0].requestHeaders.authorization).to.equal('Bearer ***');
    expect(JSON.stringify(attempts[0].requestHeaders)).to.not.include('svc-token-xyz');
  });

  it('stale sending：startAt 超时后 runDue 回收为 retrying 并可再次 claim', async () => {
    await fastify.close();
    fastify = await buildApp({
      staleSendingTimeoutMs: 60 * 1000,
      httpClient: { inject: async () => ({ statusCode: 200, headers: {}, body: 'ok' }) }
    });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'stale应用', uid: 'stale_app' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: 'stale端点',
        url: 'https://example.com/hook-stale',
        secret: 'whsec_' + Buffer.from('secret').toString('base64')
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    await attempts[0].update({
      status: 'sending',
      startAt: new Date(Date.now() - 10 * 60 * 1000),
      nextAttemptAt: new Date(Date.now() - 1000)
    });

    const run = await fastify.webhook.services.delivery.runDue(10);
    expect(run.reclaimed).to.be.at.least(1);
    await attempts[0].reload();
    // runDue 回收后会再次 claim 并成功投递
    expect(attempts[0].status).to.equal('success');
  });

  it('kne-oidc 出站：大小写不敏感覆盖已有 Authorization 头', async () => {
    const captured = [];
    await fastify.close();
    fastify = await buildApp({
      httpClient: {
        inject: async request => {
          captured.push(request);
          return { statusCode: 200, headers: {}, body: 'ok' };
        }
      },
      getOutboundAccessToken: async () => 'svc-token-overwrite'
    });
    app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: '覆盖头应用', uid: 'oidc_hdr' });
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: '覆盖头端点',
        url: 'https://app.example.com/api/hooks',
        secret: 'whsec_' + Buffer.from('secret').toString('base64'),
        headers: { Authorization: 'Basic abc' },
        options: {
          outboundAuth: { type: 'kne-oidc', resource: 'https://app.example.com/api' }
        }
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({ where: { messageId: result.id } });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(true);
    expect(captured).to.have.length(1);
    const headerKeys = Object.keys(captured[0].headers).filter(key => key.toLowerCase() === 'authorization');
    expect(headerKeys).to.deep.equal(['authorization']);
    expect(captured[0].headers.authorization).to.equal('Bearer svc-token-overwrite');
    expect(captured[0].headers.Authorization).to.equal(undefined);
  });

  it('kne-oidc 出站：未配置 token 解析器时投递失败可重试', async () => {
    endpoint = await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      {
        applicationId: String(app.id),
        name: '缺token端点',
        url: 'https://example.com/hook-oidc',
        secret: 'whsec_' + Buffer.from('secret').toString('base64'),
        options: { outboundAuth: { type: 'kne-oidc', resource: 'https://example.com/api' } }
      }
    );
    const result = await fastify.webhook.services.message.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), type: 'user.signup', payload: {} }
    );
    const attempts = await fastify.webhook.models.attempt.findAll({
      where: { messageId: result.id, endpointId: endpoint.id }
    });
    const dispatchResult = await fastify.webhook.services.delivery.dispatch('tenant_test', attempts[0].id);
    expect(dispatchResult.success).to.equal(false);
    expect(dispatchResult.retrying).to.equal(true);
    const updated = await fastify.webhook.models.attempt.findByPk(attempts[0].id);
    expect(updated.error).to.match(/getOutboundAccessToken|fastify-oidc|access_token|未配置/);
  });

  it('kne-oidc 出站：创建端点缺少 resource 被拒绝', async () => {
    try {
      await fastify.webhook.services.endpoint.create(
        { tenantId: 'tenant_test' },
        {
          applicationId: String(app.id),
          name: '非法oidc',
          url: 'https://example.com/hook',
          options: { outboundAuth: { type: 'kne-oidc' } }
        }
      );
      expect.fail('应该抛出错误');
    } catch (error) {
      expect(error.message).to.include('resource');
    }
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
