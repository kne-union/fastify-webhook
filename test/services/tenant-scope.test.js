'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');
const { signHeaders, generateSecret } = require('../../libs/utils/signature');

describe('租户作用域：全局与租户共用一套实现', () => {
  let fastify;

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
      fastify = null;
    }
  });

  it('未传 tenantId 时读写全局记录', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    const app = await services.application.create({}, { name: '全局应用', uid: 'global_app' });
    expect(app.tenantId).to.equal('');

    const endpoint = await services.endpoint.create({}, { applicationId: String(app.id), name: '全局端点', url: 'https://example.com/global', uid: 'global_ep' });
    expect(endpoint.tenantId).to.equal('');

    const list = await services.application.list({});
    expect(list.totalCount).to.equal(1);
    expect(list.pageData[0].tenantId).to.equal('');
    expect(endpoint.id).to.exist;
  });

  it('租户之间严格隔离，不传租户只看到全局记录', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    await services.application.create({}, { name: '全局应用', uid: 'scope_global' });
    await services.application.create({ tenantId: 't1' }, { name: '租户一应用', uid: 'scope_t1' });
    await services.application.create({ tenantId: 't2' }, { name: '租户二应用', uid: 'scope_t2' });

    const globalList = await services.application.list({});
    const t1List = await services.application.list({ tenantId: 't1' });
    const t2List = await services.application.list({ tenantId: 't2' });

    expect(globalList.pageData.map(item => item.uid)).to.deep.equal(['scope_global']);
    expect(t1List.pageData.map(item => item.uid)).to.deep.equal(['scope_t1']);
    expect(t2List.pageData.map(item => item.uid)).to.deep.equal(['scope_t2']);
  });

  it('环境按租户隔离：跨租户不可 list/save', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    const envT1 = await services.environment.create({ tenantId: 't1' }, { name: 'env-t1', uid: 'env_t1' });
    const envT2 = await services.environment.create({ tenantId: 't2' }, { name: 'env-t2', uid: 'env_t2' });
    expect(envT1.tenantId).to.equal('t1');
    expect(envT2.tenantId).to.equal('t2');

    const t1List = await services.environment.list({ tenantId: 't1' });
    const t2List = await services.environment.list({ tenantId: 't2' });
    expect(t1List.list.map(item => item.uid)).to.deep.equal(['env_t1']);
    expect(t2List.list.map(item => item.uid)).to.deep.equal(['env_t2']);

    try {
      await services.environment.save({ tenantId: 't1' }, { id: envT2.id, name: 'hacked' });
      expect.fail('应该抛出错误');
    } catch (error) {
      expect(error.message).to.include('环境不存在');
    }
  });

  it('应用列表可按 environmentId / region 过滤', async () => {
    fastify = await buildApp({ tenantId: 'tenant_test' });
    const services = fastify.webhook.services;
    const envA = await services.environment.create({ tenantId: 'tenant_test' }, { name: 'aaa', uid: 'env_aaa', region: 'r1' });
    const envB = await services.environment.create({ tenantId: 'tenant_test' }, { name: 'bbb', uid: 'env_bbb', region: 'r2' });
    await services.application.create({ tenantId: 'tenant_test' }, { name: 'a1', uid: 'app_env_a', environmentId: envA.id, region: 'r1' });
    await services.application.create({ tenantId: 'tenant_test' }, { name: 'a2', uid: 'app_env_b', environmentId: envB.id, region: 'r2' });

    const filtered = await services.application.list({ tenantId: 'tenant_test' }, { environmentId: envA.id });
    expect(filtered.totalCount).to.equal(1);
    expect(filtered.pageData[0].uid).to.equal('app_env_a');

    const byRegion = await services.application.list({ tenantId: 'tenant_test' }, { region: 'r2' });
    expect(byRegion.totalCount).to.equal(1);
    expect(byRegion.pageData[0].uid).to.equal('app_env_b');
  });

  it('事件目录租户记录优先，缺失时回退全局', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    const globalEvent = await services.eventType.create({}, { name: 'order.created', displayName: '全局订单创建' });
    const globalCatalog = await services.eventType.getCatalog({ tenantId: 't1' });
    expect(globalCatalog).to.have.length(1);
    expect(globalCatalog[0].displayName).to.equal('全局订单创建');

    const copied = await services.eventType.copyToTenant({ tenantId: 't1' }, { id: globalEvent.id });
    expect(copied.tenantId).to.equal('t1');
    await services.eventType.save({ tenantId: 't1' }, { id: copied.id, displayName: '租户订单创建' });

    const tenantCatalog = await services.eventType.getCatalog({ tenantId: 't1' });
    expect(tenantCatalog).to.have.length(1);
    expect(tenantCatalog[0].displayName).to.equal('租户订单创建');

    const globalAfter = await services.eventType.getCatalog({});
    expect(globalAfter[0].displayName).to.equal('全局订单创建');
  });

  it('运营事件订阅支持全局回退', async () => {
    const sent = [];
    fastify = await buildApp({
      tenantId: '',
      httpClient: {
        inject: async request => {
          sent.push(request);
          return { statusCode: 200, headers: {}, body: '' };
        }
      }
    });
    const services = fastify.webhook.services;

    await services.operational.subscribe({}, { url: 'https://example.com/ops', eventTypes: ['message.created'] });
    const result = await services.operational.emit({ tenantId: 't1' }, 'message.created', { messageId: 'm1' });

    expect(result.sent).to.equal(1);
    expect(sent).to.have.length(1);
  });

  it('公共入站端点按记录所属租户解析作用域', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    const app = await services.application.create({ tenantId: 't1' }, { name: '入站应用', uid: 'tenant_in_app' });
    const endpoint = await services.endpoint.create(
      { tenantId: 't1' },
      {
        applicationId: String(app.id),
        name: '租户入站端点',
        uid: 'tenant_in_ep',
        direction: 'inbound',
        url: 'https://example.com/in',
        secret: generateSecret()
      }
    );
    const storedEndpoint = await fastify.webhook.models.endpoint.findByPk(endpoint.id);
    const rawBody = JSON.stringify({ type: 'invoice.paid' });
    const headers = signHeaders({ id: 'evt_tenant_inbound', rawBody, secret: storedEndpoint.secret });
    const result = await services.inbound.receive({ headers, rawBody, body: JSON.parse(rawBody), method: 'POST', url: '/api/v1/webhook/webhook/invoke/tenant_in_ep' }, { code: () => {} }, 'tenant_in_ep');

    expect(result.status).to.equal('received');
    const inbox = await fastify.webhook.models.inbox.findOne({ where: { webhookId: 'evt_tenant_inbound' } });
    expect(inbox.tenantId).to.equal('t1');
  });

  it('应用只能绑定本租户存在的环境，跨租户或不存在的 environmentId 被拒绝', async () => {
    fastify = await buildApp({ tenantId: '' });
    const services = fastify.webhook.services;

    const envT1 = await services.environment.create({ tenantId: 't1' }, { name: '租户一环境', uid: 'env_t1' });
    const envT2 = await services.environment.create({ tenantId: 't2' }, { name: '租户二环境', uid: 'env_t2' });

    const app = await services.application.create({ tenantId: 't1' }, { name: '带环境应用', environmentId: String(envT1.id) });
    expect(app.environmentId).to.equal(String(envT1.id));

    let createError;
    try {
      await services.application.create({ tenantId: 't1' }, { name: '越权环境应用', environmentId: String(envT2.id) });
    } catch (error) {
      createError = error;
    }
    expect(createError).to.be.an('error');
    expect(createError.message).to.equal('环境不存在');

    let saveError;
    try {
      await services.application.save({ tenantId: 't1' }, { id: String(app.id), environmentId: String(envT2.id) });
    } catch (error) {
      saveError = error;
    }
    expect(saveError).to.be.an('error');
    expect(saveError.message).to.equal('环境不存在');
  });

  it('端点 uid 全局唯一：跨租户占用返回 409 而不是撞库 500', async () => {
    fastify = await buildApp({});
    const services = fastify.webhook.services;
    const authA = { tenantId: 'tenant_a' };
    const authB = { tenantId: 'tenant_b' };
    const appA = await services.application.create(authA, { name: 'a-app' });
    const appB = await services.application.create(authB, { name: 'b-app' });
    await services.endpoint.create(authA, {
      applicationId: appA.id,
      name: 'a-ep',
      uid: 'shared-inbound-uid',
      url: 'https://example.com/a',
      eventTypes: ['x']
    });

    let error = null;
    try {
      await services.endpoint.create(authB, {
        applicationId: appB.id,
        name: 'b-ep',
        uid: 'shared-inbound-uid',
        url: 'https://example.com/b',
        eventTypes: ['x']
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).to.exist;
    expect(error.statusCode).to.equal(409);
    expect(await fastify.webhook.models.endpoint.count({ where: { uid: 'shared-inbound-uid' } })).to.equal(1);
  });
});
