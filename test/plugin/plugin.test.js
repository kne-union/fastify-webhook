'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

describe('插件启动与模型注册', () => {
  let fastify;
  before(async () => {
    fastify = await buildApp();
  });
  after(async () => {
    await fastify.close();
  });

  it('命名空间存在', () => {
    expect(fastify.webhook).to.exist;
    expect(fastify.webhook.services).to.exist;
    expect(fastify.webhook.models).to.exist;
    expect(fastify.webhook.utils).to.exist;
  });

  it('全部核心 service 已注册', () => {
    const expected = [
      'application', 'endpoint', 'message', 'attempt', 'delivery', 'scheduler',
      'transform', 'operational', 'eventType', 'appPortal', 'inbound', 'ingest',
      'stream', 'sink', 'polling', 'customDomain', 'retention', 'play', 'mcp'
    ];
    expected.forEach(name => {
      expect(fastify.webhook.services[name], `service ${name}`).to.exist;
    });
  });

  it('20 张表全部注册', () => {
    const models = fastify.webhook.models;
    const expected = [
      'environment', 'application', 'endpoint', 'message', 'attempt', 'eventType',
      'channel', 'idempotency', 'inbox', 'ingestSource', 'ingestToken',
      'pollingEndpoint', 'pollingConsumer', 'stream', 'sink', 'streamEvent',
      'transformation', 'appPortalSession', 'operationalSubscription', 'customDomain'
    ];
    expected.forEach(name => {
      expect(models[name], `model ${name}`).to.exist;
    });
  });

  it('工具函数已暴露', () => {
    expect(fastify.webhook.utils.sign).to.be.a('function');
    expect(fastify.webhook.utils.verify).to.be.a('function');
    expect(fastify.webhook.utils.generateId).to.be.a('function');
  });
});

describe('应用与端点 CRUD', () => {
  let fastify;
  before(async () => {
    fastify = await buildApp();
  });
  after(async () => {
    await fastify.close();
  });

  it('创建应用并查询', async () => {
    const created = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/application/create',
      payload: { name: '测试应用', uid: 'cus_001' }
    });
    expect(created.statusCode).to.equal(200);
    const body = created.json();
    expect(body.name).to.equal('测试应用');

    const list = await fastify.inject({ method: 'GET', url: '/api/v1/webhook/application/list' });
    expect(list.statusCode).to.equal(200);
    expect(list.json().totalCount).to.be.greaterThan(0);
  });

  it('创建端点（自动生成密钥）', async () => {
    const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: '端点测试应用', uid: 'cus_ep' });
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/endpoint/create',
      payload: {
        applicationId: String(app.id),
        name: '主端点',
        url: 'https://example.com/hooks',
        eventTypes: ['user.signup']
      }
    });
    expect(response.statusCode).to.equal(200);
    const body = response.json();
    expect(body.id).to.exist;
    expect(body.secret).to.match(/^whsec_/);
  });

  it('拒绝私网端点地址', async () => {
    const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'SSRF 应用', uid: 'cus_ssrf' });
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/endpoint/create',
      payload: { applicationId: String(app.id), name: '私网端点', url: 'http://127.0.0.1:8080/hook' }
    });
    expect(response.statusCode).to.be.greaterThanOrEqual(400);
  });

  it('环境 save 接受 region/uid；有关联应用时硬删拒绝，无关联可删', async () => {
    const created = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/environment/create',
      payload: { name: '预发', region: 'cn-east', uid: 'env_staging' }
    });
    expect(created.statusCode).to.equal(200);
    expect(created.json().tenantId).to.equal('tenant_test');
    const envId = created.json().id;

    const saved = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/environment/save',
      payload: { id: envId, name: '预发改', region: 'cn-north', uid: 'env_staging_v2', settings: { autoDisable: false } }
    });
    expect(saved.statusCode).to.equal(200);
    expect(saved.json()).to.include({ name: '预发改', region: 'cn-north', uid: 'env_staging_v2' });
    expect(saved.json().settings?.autoDisable).to.equal(false);

    await fastify.webhook.services.application.create(
      { tenantId: 'tenant_test' },
      { name: '绑环境应用', uid: 'cus_env_bound', environmentId: envId }
    );
    const blocked = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/environment/remove',
      payload: { id: envId }
    });
    expect(blocked.statusCode).to.be.greaterThanOrEqual(400);

    const emptyEnv = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/environment/create',
      payload: { name: '可删环境', region: 'default', uid: 'env_deletable' }
    });
    const removed = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/environment/remove',
      payload: { id: emptyEnv.json().id }
    });
    expect(removed.statusCode).to.equal(200);
    const list = await fastify.inject({ method: 'GET', url: '/api/v1/webhook/environment/list' });
    expect(list.json().list.some(item => item.uid === 'env_deletable')).to.equal(false);
  });

  it('polling-endpoint/list 返回 kind=polling 端点', async () => {
    const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: '轮询应用', uid: 'cus_poll' });
    await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), name: '轮询端点', kind: 'polling', url: 'https://example.com/poll' }
    );
    await fastify.webhook.services.endpoint.create(
      { tenantId: 'tenant_test' },
      { applicationId: String(app.id), name: '普通端点', url: 'https://example.com/hooks' }
    );
    const response = await fastify.inject({ method: 'GET', url: '/api/v1/webhook/polling-endpoint/list?perPage=50' });
    expect(response.statusCode).to.equal(200);
    const body = response.json();
    expect(body.pageData.every(item => item.kind === 'polling')).to.equal(true);
    expect(body.pageData.some(item => item.name === '轮询端点')).to.equal(true);
    expect(body.pageData.some(item => item.name === '普通端点')).to.equal(false);
  });

  it('ingest/source/list 支持 name 关键字过滤（querystring 未被 schema 丢弃）', async () => {
    await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/ingest/source/create',
      payload: { name: 'GitHub 入站', type: 'github', uid: 'ing_github' }
    });
    const created = await fastify.inject({
      method: 'POST',
      url: '/api/v1/webhook/ingest/source/create',
      payload: { name: 'Stripe 入站', type: 'stripe', uid: 'ing_stripe' }
    });
    expect(created.statusCode).to.equal(200);

    const hit = await fastify.inject({ method: 'GET', url: '/api/v1/webhook/ingest/source/list?name=GitHub&perPage=50' });
    expect(hit.statusCode).to.equal(200);
    const hitBody = hit.json();
    expect(hitBody.pageData.length).to.equal(1);
    expect(hitBody.pageData[0].uid).to.equal('ing_github');

    const miss = await fastify.inject({ method: 'GET', url: '/api/v1/webhook/ingest/source/list?name=__no_such__&perPage=50' });
    expect(miss.json().totalCount).to.equal(0);
  });
});
