'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');
const { resolveErrorStatus, serializeError } = require('../../libs/utils/error');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('错误归一化与限流维度', () => {
  describe('resolveErrorStatus', () => {
    it('显式 statusCode 优先于语义推断', () => {
      const error = new Error('资源不存在');
      error.statusCode = 422;
      expect(resolveErrorStatus(error)).to.equal(422);
    });

    it('按语义映射 401 / 404 / 409 / 400', () => {
      expect(resolveErrorStatus(new Error('webhook 签名校验失败'))).to.equal(401);
      expect(resolveErrorStatus(new Error('Portal 会话无效或已过期'))).to.equal(401);
      expect(resolveErrorStatus(new Error('端点不存在'))).to.equal(404);
      expect(resolveErrorStatus(new Error('端点名称已存在'))).to.equal(409);
      expect(resolveErrorStatus(new Error('事件类型 type 不能为空'))).to.equal(400);
    });

    it('ORM 约束错误不再落到 500', () => {
      const unique = new Error('Validation error');
      unique.name = 'SequelizeUniqueConstraintError';
      expect(resolveErrorStatus(unique)).to.equal(409);

      const invalid = new Error('Validation error');
      invalid.name = 'SequelizeValidationError';
      expect(resolveErrorStatus(invalid)).to.equal(400);
    });

    it('未知异常仍然是 500', () => {
      expect(resolveErrorStatus(new Error('socket hang up'))).to.equal(500);
      expect(resolveErrorStatus(undefined)).to.equal(500);
    });
  });

  describe('serializeError', () => {
    it('5xx 不回显内部错误信息', () => {
      const error = new Error('SQLITE_ERROR: no such table t_webhook_message');
      const body = serializeError(error, 500);
      expect(body).to.deep.equal({ statusCode: 500, error: 'Internal Server Error', message: 'Internal Server Error' });
      expect(JSON.stringify(body)).to.not.contain('SQLITE_ERROR');
    });

    it('4xx 保留可读信息与校验明细', () => {
      const error = new Error('body must have required property type');
      error.validation = [{ instancePath: '/', message: "must have required property 'type'" }];
      const body = serializeError(error, 400);
      expect(body.statusCode).to.equal(400);
      expect(body.error).to.equal('Bad Request');
      expect(body.message).to.contain('required property');
      expect(body.validation).to.be.an('array').with.length(1);
    });

    it('唯一键冲突给可读文案而不是 Validation error', () => {
      const error = new Error('Validation error');
      error.name = 'SequelizeUniqueConstraintError';
      error.fields = { uid: 'abc' };
      const body = serializeError(error);
      expect(body.statusCode).to.equal(409);
      expect(body.message).to.equal('资源已存在（唯一键冲突）：uid');
    });
  });

  describe('HTTP 层', () => {
    let fastify;

    afterEach(async () => {
      if (fastify) {
        await fastify.close();
        fastify = null;
      }
    });

    it('并发唯一键冲突返回 409 而不是 500', async () => {
      fastify = await buildApp({ allowPrivateUrl: true });
      const original = fastify.webhook.services.message.create;
      fastify.webhook.services.message.create = async () => {
        const error = new Error('Validation error');
        error.name = 'SequelizeUniqueConstraintError';
        throw error;
      };
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/v1/webhook/message/create',
        payload: { applicationId: '1', type: 'user.created' }
      });
      expect(response.statusCode).to.equal(409);
      fastify.webhook.services.message.create = original;
    });

    it('内部异常返回 500 且不泄露错误详情', async () => {
      fastify = await buildApp({ allowPrivateUrl: true });
      const original = fastify.webhook.services.message.create;
      fastify.webhook.services.message.create = async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.8:5432');
      };
      const response = await fastify.inject({
        method: 'POST',
        url: '/api/v1/webhook/message/create',
        payload: { applicationId: '1', type: 'user.created' }
      });
      expect(response.statusCode).to.equal(500);
      expect(response.body).to.not.contain('ECONNREFUSED');
      fastify.webhook.services.message.create = original;
    });

    it('错误处理仅封装在 webhook 路由，不覆盖宿主 errorHandler', async () => {
      const Fastify = require('fastify');
      fastify = Fastify({ logger: false });
      let hostHandlerCalled = false;
      fastify.setErrorHandler((error, request, reply) => {
        hostHandlerCalled = true;
        reply.code(503).send({ from: 'host', message: error.message });
      });
      await fastify.register(require('@kne/fastify-sequelize'), {
        db: { dialect: 'sqlite', storage: ':memory:', logging: false }
      });
      if (!fastify.sequelize.syncPromise) {
        fastify.sequelize.syncPromise = Promise.resolve();
      }
      await fastify.register(require('../../index'), {
        prefix: '/api/v1/webhook',
        publicPrefix: '/api/v1/webhook',
        tenantId: 'tenant_test',
        schedulerInterval: 0,
        retentionInterval: 0,
        autoload: false
      });
      fastify.get('/api/v1/tenant/boom', async () => {
        throw new Error('business boom');
      });
      await fastify.ready();
      await fastify.sequelize.instance.sync({ force: true });

      const hostResponse = await fastify.inject({ method: 'GET', url: '/api/v1/tenant/boom' });
      expect(hostHandlerCalled).to.equal(true);
      expect(hostResponse.statusCode).to.equal(503);
      expect(JSON.parse(hostResponse.body)).to.deep.equal({ from: 'host', message: 'business boom' });

      const original = fastify.webhook.services.message.create;
      fastify.webhook.services.message.create = async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.8:5432');
      };
      const webhookResponse = await fastify.inject({
        method: 'POST',
        url: '/api/v1/webhook/message/create',
        payload: { applicationId: '1', type: 'user.created' }
      });
      expect(webhookResponse.statusCode).to.equal(500);
      expect(webhookResponse.body).to.not.contain('ECONNREFUSED');
      expect(JSON.parse(webhookResponse.body).from).to.equal(undefined);
      fastify.webhook.services.message.create = original;
    });
  });

  it('应用级限流按应用维度共享，多端点不会放大吞吐', async () => {
    const fastify = await buildApp({
      allowPrivateUrl: true,
      httpClient: { request: async () => ({ status: 200, headers: {}, body: 'ok' }) }
    });
    const auth = { tenantId: 'tenant_test' };
    const application = await fastify.webhook.services.application.create(auth, { name: 'shared-rate', throttleRate: 1 });
    for (const name of ['ep-a', 'ep-b']) {
      await fastify.webhook.services.endpoint.create(auth, {
        applicationId: application.id,
        name,
        url: `https://example.com/${name}`,
        eventTypes: ['rate.test']
      });
    }
    await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'rate.test', payload: { k: 1 } });

    const first = await fastify.webhook.services.delivery.runDue();
    const firstSuccess = first.results.filter(item => item.success).length;
    const firstWaiting = first.results.filter(item => item.reason === 'throttle-wait').length;
    expect(firstSuccess).to.equal(1);
    expect(firstWaiting).to.equal(1);

    await sleep(1100);
    const second = await fastify.webhook.services.delivery.runDue();
    expect(second.results.filter(item => item.success).length).to.equal(1);

    const rows = await fastify.webhook.models.attempt.findAll({ raw: true });
    expect(rows.every(item => item.status === 'success')).to.equal(true);
    expect(rows.every(item => item.retryCount === 0)).to.equal(true);
    await fastify.close();
  });
});
