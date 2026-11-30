'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');
const { signHeaders, generateSecret } = require('../../libs/utils/signature');

describe('高级功能集成测试', () => {
  let fastify;
  beforeEach(async () => {
    fastify = await buildApp({ httpClient: { inject: async () => ({ statusCode: 200, headers: {}, body: '' }) } });
  });
  afterEach(async () => {
    await fastify.close();
  });

  describe('Inbound 接收', () => {
    let endpoint;
    beforeEach(async () => {
      const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'inbound app', uid: 'in_app' });
      const ep = await fastify.webhook.services.endpoint.create({ tenantId: 'tenant_test' }, { applicationId: String(app.id), name: 'inbound', url: 'https://example.com/in', direction: 'inbound', uid: 'in_ep', secret: generateSecret() });
      endpoint = await fastify.webhook.models.endpoint.findByPk(ep.id);
    });

    it('验签通过后接收并去重', async () => {
      const rawBody = JSON.stringify({ type: 'invoice.paid' });
      const id = 'evt_inbound_1';
      const headers = signHeaders({ id, rawBody, secret: endpoint.secret });
      headers['webhook-event-type'] = 'invoice.paid';
      const request = { headers, rawBody, body: JSON.parse(rawBody), method: 'POST', url: '/api/v1/webhook/webhook/invoke/in_ep' };
      const first = await fastify.webhook.services.inbound.receive(request, { code: () => {} }, 'in_ep');
      expect(first.status).to.equal('received');
      const second = await fastify.webhook.services.inbound.receive(request, { code: () => {} }, 'in_ep');
      expect(second.duplicate).to.equal(true);
    });

    it('错误签名被拒绝', async () => {
      const rawBody = JSON.stringify({ type: 'x' });
      const headers = signHeaders({ id: 'evt_bad', rawBody, secret: generateSecret() });
      try {
        await fastify.webhook.services.inbound.receive({ headers, rawBody, body: {}, method: 'POST', url: '/x' }, { code: () => {} }, 'in_ep');
        expect.fail('应抛出错误');
      } catch (error) {
        expect(error.statusCode).to.equal(401);
      }
    });
  });

  describe('App Portal', () => {
    it('生成 magic link 并校验会话', async () => {
      const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'portal app', uid: 'portal_app' });
      const access = await fastify.webhook.services.appPortal.appPortalAccess({ tenantId: 'tenant_test' }, { applicationId: String(app.id), sessionId: 'session-1', featureFlags: ['messageList'] });
      expect(access.token).to.exist;
      expect(access.url).to.include('token=');
      const session = await fastify.webhook.services.appPortal.verifySession(access.token);
      expect(String(session.applicationId)).to.equal(String(app.id));
      expect(session.featureFlags).to.include('messageList');
    });

    it('按 sessionId 批量失效会话', async () => {
      const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_test' }, { name: 'portal app2', uid: 'portal_app2' });
      await fastify.webhook.services.appPortal.appPortalAccess({ tenantId: 'tenant_test' }, { applicationId: String(app.id), sessionId: 'expire-me' });
      const result = await fastify.webhook.services.appPortal.expireAll({ tenantId: 'tenant_test' }, { sessionId: 'expire-me' });
      expect(result.expired).to.be.greaterThan(0);
    });
  });

  describe('变换脚本', () => {
    it('沙箱执行变换并修改 payload', async () => {
      const code = 'function handler(webhook) { webhook.payload.modified = true; webhook.url = "https://modified.example.com"; return webhook; }';
      const result = await fastify.webhook.services.transform.run(code, {
        method: 'POST',
        url: 'https://original.com',
        payload: { a: 1 }
      });
      expect(result.payload.modified).to.equal(true);
      expect(result.url).to.equal('https://modified.example.com');
    });

    it('变换脚本 cancel 生效', async () => {
      const code = 'function handler(webhook) { webhook.cancel = true; return webhook; }';
      const result = await fastify.webhook.services.transform.run(code, { method: 'POST', url: 'https://x.com' });
      expect(result.cancel).to.equal(true);
    });

    it('变换脚本无法访问 require', async () => {
      const code = 'function handler(webhook) { webhook.payload.hasRequire = typeof require; return webhook; }';
      const result = await fastify.webhook.services.transform.run(code, { payload: {} });
      expect(result.payload.hasRequire).to.equal('undefined');
    });
  });

  describe('事件目录与类型生成', () => {
    it('创建事件类型并导入 OpenAPI', async () => {
      await fastify.webhook.services.eventType.create(
        { tenantId: 'tenant_test' },
        {
          name: 'user.signup',
          displayName: '用户注册',
          schema: { type: 'object', properties: { id: { type: 'string' } } }
        }
      );
      const catalog = await fastify.webhook.services.eventType.getCatalog({ tenantId: 'tenant_test' });
      expect(catalog.some(item => item.name === 'user.signup')).to.equal(true);

      const result = await fastify.webhook.services.eventType.importOpenApi(
        { tenantId: 'tenant_test' },
        {
          document: {
            openapi: '3.1.0',
            webhooks: {
              'invoice.paid': {
                post: { description: '支付完成', requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } },
                'x-webhook-group-name': '账单'
              }
            }
          }
        }
      );
      expect(result.imported).to.be.greaterThan(0);
    });

    it('生成 TS 类型定义', async () => {
      await fastify.webhook.services.eventType.create(
        { tenantId: 'tenant_test' },
        {
          name: 'order.created',
          displayName: '订单创建',
          schema: { type: 'object' }
        }
      );
      const result = await fastify.webhook.services.eventType.generateTypes({ tenantId: 'tenant_test' });
      expect(result.typescript).to.include("'order.created'");
    });
  });

  describe('Stream/Sink', () => {
    it('创建 Stream 与 Sink 并发布事件', async () => {
      const stream = await fastify.webhook.services.stream.createStream({ tenantId: 'tenant_test' }, { name: 'test stream' });
      const sink = await fastify.webhook.services.stream.createSink({ tenantId: 'tenant_test' }, String(stream.id), {
        type: 'datadog',
        config: { url: 'https://example.com/ingest', format: 'jsonl' }
      });
      expect(sink.type).to.equal('datadog');
      const sinks = await fastify.webhook.services.stream.listSinks({ tenantId: 'tenant_test' }, { streamId: String(stream.id) });
      expect(sinks).to.have.length(1);
    });
  });

  describe('Ingest', () => {
    it('创建 Source 并轮换 token', async () => {
      const source = await fastify.webhook.services.ingest.create(
        { tenantId: 'tenant_test' },
        {
          name: 'github hooks',
          type: 'github',
          config: { secret: 's' },
          destinations: []
        }
      );
      expect(source.token).to.exist;
      const rotated = await fastify.webhook.services.ingest.rotateToken({ tenantId: 'tenant_test' }, { sourceId: String(source.id) });
      expect(rotated.token).to.exist;
      const tokens = await fastify.webhook.models.ingestToken.findAll({ where: { sourceId: source.id } });
      expect(tokens.length).to.equal(2); // 新旧并存
    });

    it('列出支持的 Provider', () => {
      const providers = fastify.webhook.services.ingest.listProviders();
      expect(providers).to.include('github');
      expect(providers).to.include('stripe');
      expect(providers).to.include('genericWebhook');
    });

    it('genericWebhook（无签名配置）也能创建并接收回调', async () => {
      // PROVIDERS.genericWebhook 的配置是 null，不能用真值判断，否则列表公开了却创建不了
      const auth = { tenantId: 'tenant_test' };
      const app = await fastify.webhook.services.application.create(auth, { name: 'generic-ingest' });
      await fastify.webhook.services.endpoint.create(auth, {
        applicationId: app.id,
        name: 'generic-ingest-ep',
        url: 'https://example.com/generic',
        eventTypes: ['generic.evt']
      });
      const source = await fastify.webhook.services.ingest.create(auth, {
        name: 'generic hooks',
        type: 'genericWebhook',
        destinations: [{ applicationId: String(app.id), eventType: 'generic.evt' }]
      });
      expect(source.token).to.be.a('string');

      const response = await fastify.inject({
        method: 'POST',
        url: `/api/v1/webhook/ingest/api/v1/source/${source.id}/in/${source.token}`,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify({ hello: 'generic' })
      });
      expect(response.statusCode).to.equal(200);
      expect(JSON.parse(response.body).forwarded).to.equal(1);
      const messages = await fastify.webhook.models.message.findAll({ where: { applicationId: app.id, source: 'ingest' } });
      expect(messages).to.have.length(1);
    });
  });

  describe('Play 调试器', () => {
    it('生成 token 并记录历史', async () => {
      const { token } = fastify.webhook.services.play.generate();
      fastify.webhook.services.play.configure(token, { forceStatusCode: 500 });
      const result = fastify.webhook.services.play.inbound(
        token,
        {
          method: 'POST',
          url: '/in/' + token,
          headers: {},
          rawBody: '{"a":1}'
        },
        { code: () => {} }
      );
      expect(result.status).to.equal(500);
      const history = fastify.webhook.services.play.history(token);
      expect(history.data).to.have.length(1);
    });
  });

  describe('自定义域名', () => {
    it('创建域名并返回 CNAME 目标', async () => {
      const domain = await fastify.webhook.services.customDomain.create(
        { tenantId: 'tenant_test' },
        {
          domain: 'hooks.example.com',
          service: 'ingest'
        }
      );
      expect(domain.cnameTarget).to.include('ingest');
      expect(domain.status).to.equal('pending');
    });
  });
});
