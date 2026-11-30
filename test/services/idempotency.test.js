'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

describe('幂等严格去重与限流存储', () => {
  let fastify;

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
      fastify = null;
    }
  });

  const setupApp = async (overrides = {}) => {
    fastify = await buildApp(
      Object.assign(
        {
          allowPrivateUrl: true,
          httpClient: { request: async () => ({ status: 200, headers: {}, body: 'ok' }) }
        },
        overrides
      )
    );
    const auth = { tenantId: 'tenant_test' };
    const application = await fastify.webhook.services.application.create(auth, { name: 'idem' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: application.id,
      name: 'ep',
      url: 'https://example.com/idem',
      eventTypes: ['idem.test']
    });
    return { auth, application };
  };

  it('并发同键同内容只落一条消息，后到请求复用结果', async () => {
    const { auth, application } = await setupApp();
    const payload = { applicationId: application.id, type: 'idem.test', payload: { v: 1 } };
    const meta = { idempotencyKey: 'concurrent-same', idempotencyEndpoint: 'message.create' };

    const [first, second] = await Promise.all([fastify.webhook.services.message.create(auth, payload, meta), fastify.webhook.services.message.create(auth, payload, meta)]);

    expect(String(first.id)).to.equal(String(second.id));
    const total = await fastify.webhook.models.message.count();
    expect(total).to.equal(1);
    const attempts = await fastify.webhook.models.attempt.count();
    expect(attempts).to.equal(1);
  });

  it('并发同键不同内容：只有一个成功，另一个 409', async () => {
    const { auth, application } = await setupApp();
    const meta = { idempotencyKey: 'concurrent-diff', idempotencyEndpoint: 'message.create' };
    const results = await Promise.allSettled([
      fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, meta),
      fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 2 } }, meta)
    ]);

    const rejected = results.filter(item => item.status === 'rejected');
    expect(rejected).to.have.length(1);
    expect(rejected[0].reason.statusCode).to.equal(409);
    expect(await fastify.webhook.models.message.count()).to.equal(1);
  });

  it('建消息失败会释放幂等占位，同键可以重试', async () => {
    const { auth, application } = await setupApp();
    const original = fastify.webhook.services.endpoint.findMatching;
    let calls = 0;
    fastify.webhook.services.endpoint.findMatching = async (...args) => {
      calls += 1;
      if (calls === 1) {
        throw new Error('fanout 失败');
      }
      return original.apply(fastify.webhook.services.endpoint, args);
    };

    const meta = { idempotencyKey: 'retry-after-fail', idempotencyEndpoint: 'message.create' };
    let firstError;
    try {
      await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, meta);
    } catch (error) {
      firstError = error;
    }
    expect(firstError.message).to.equal('fanout 失败');

    const retried = await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, meta);
    expect(retried.status).to.be.a('string');
    const result = retried;
    const records = await fastify.webhook.models.idempotency.findAll({ raw: true });
    expect(records).to.have.length(1);
    const cached = typeof records[0].response === 'string' ? JSON.parse(records[0].response) : records[0].response;
    expect(cached).to.be.an('object');
    expect(cached.id).to.equal(result.id);
  });

  it('过期幂等记录会被接管，不会把 key 永久锁死', async () => {
    const { auth, application } = await setupApp();
    await fastify.webhook.models.idempotency.create({
      key: 'expired-key',
      endpoint: 'message.create',
      tenantId: 'tenant_test',
      fingerprint: 'stale',
      response: { id: 'stale' },
      expiresAt: new Date(Date.now() - 1000)
    });

    const result = await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, { idempotencyKey: 'expired-key', idempotencyEndpoint: 'message.create' });
    expect(result.id).to.not.equal('stale');
    const record = await fastify.webhook.models.idempotency.findOne({ where: { key: 'expired-key' }, raw: true });
    expect(record.fingerprint).to.not.equal('stale');
  });

  it('僵死占位（进程崩溃留下的空结果）会被接管', async () => {
    const { auth, application } = await setupApp({ idempotencyStaleMs: 0 });
    await fastify.webhook.models.idempotency.create({
      key: 'stale-claim',
      endpoint: 'message.create',
      tenantId: 'tenant_test',
      fingerprint: 'whatever',
      response: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    });

    const result = await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, { idempotencyKey: 'stale-claim', idempotencyEndpoint: 'message.create' });
    expect(result.status).to.be.a('string');
    const record = await fastify.webhook.models.idempotency.findOne({ where: { key: 'stale-claim' }, raw: true });
    expect(record.response).to.not.equal(null);
  });

  it('历史软删占位不会永久锁死同一个 key', async () => {
    const { auth, application } = await setupApp();
    const stale = await fastify.webhook.models.idempotency.create({
      key: 'soft-deleted-key',
      endpoint: 'message.create',
      tenantId: 'tenant_test',
      fingerprint: 'stale',
      response: { id: 'stale' },
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    });
    // 软删后仍占用唯一索引，这是之前同键重试一直撞键的根因
    await stale.destroy();
    const left = await fastify.webhook.models.idempotency.findOne({ where: { key: 'soft-deleted-key' }, paranoid: false, raw: true });
    expect(left.deletedAt).to.not.equal(null);

    const result = await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } }, { idempotencyKey: 'soft-deleted-key', idempotencyEndpoint: 'message.create' });
    expect(result.id).to.not.equal('stale');
  });

  it('throttleStore 可接管限流窗口，多实例共享同一份计数', async () => {
    const calls = [];
    const memory = new Map();
    const throttleStore = {
      consume: (key, rate, windowMs) => {
        calls.push({ key, rate, windowMs });
        const now = Date.now();
        const hits = (memory.get(key) || []).filter(ts => now - ts < windowMs);
        if (hits.length >= rate) {
          memory.set(key, hits);
          return windowMs - (now - hits[0]);
        }
        hits.push(now);
        memory.set(key, hits);
        return 0;
      }
    };
    const { auth, application } = await setupApp({ throttleStore });
    await fastify.webhook.models.application.update({ throttleRate: 1 }, { where: { id: application.id } });
    await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 1 } });
    await fastify.webhook.services.message.create(auth, { applicationId: application.id, type: 'idem.test', payload: { v: 2 } });

    const firstTick = await fastify.webhook.services.delivery.runDue();
    expect(firstTick.results.filter(item => item.success)).to.have.length(1);
    expect(firstTick.results.filter(item => item.reason === 'throttle-wait')).to.have.length(1);
    expect(calls[0]).to.deep.equal({ key: `application:${application.id}`, rate: 1, windowMs: 1000 });
  });
});
