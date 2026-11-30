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

    const endpoint = await services.endpoint.create(
      {},
      { applicationId: String(app.id), name: '全局端点', url: 'https://example.com/global', uid: 'global_ep' }
    );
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
    const result = await services.inbound.receive(
      { headers, rawBody, body: JSON.parse(rawBody), method: 'POST', url: '/api/v1/webhook/webhook/invoke/tenant_in_ep' },
      { code: () => {} },
      'tenant_in_ep'
    );

    expect(result.status).to.equal('received');
    const inbox = await fastify.webhook.models.inbox.findOne({ where: { webhookId: 'evt_tenant_inbound' } });
    expect(inbox.tenantId).to.equal('t1');
  });
});
