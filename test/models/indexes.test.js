'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

describe('唯一索引软删语义', () => {
  let fastify;

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
      fastify = null;
    }
  });

  it('所有唯一索引都带 deleted_at IS NULL，软删记录不占用键位', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const missing = [];
    Object.entries(fastify.webhook.models).forEach(([name, model]) => {
      const uniqueIndexes = (model.options.indexes || []).filter(index => index.unique);
      uniqueIndexes.forEach(index => {
        if (index.where?.deleted_at !== null) {
          missing.push(`${name}(${index.fields.join(',')})`);
        }
      });
    });
    expect(missing).to.deep.equal([]);
  });

  it('幂等索引在库里生成的是部分唯一索引', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const [rows] = await fastify.sequelize.instance.query("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name LIKE '%idempotency%'");
    const sql = rows.map(row => row.sql || '').join(' ');
    expect(sql).to.contain('CREATE UNIQUE INDEX');
    expect(sql).to.contain('WHERE `deleted_at` IS NULL');
  });

  it('软删后同一 uid 可以重新创建应用（旧唯一索引会撞键）', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const first = await fastify.webhook.services.application.create(auth, { name: 'reuse-app', uid: 'reuse_uid' });
    await fastify.webhook.services.application.remove(auth, { id: first.id });

    const second = await fastify.webhook.services.application.create(auth, { name: 'reuse-app-2', uid: 'reuse_uid' });
    expect(String(second.id)).to.not.equal(String(first.id));
    // 软删记录仍在，只是不再参与唯一约束
    const total = await fastify.webhook.models.application.count({ paranoid: false });
    expect(total).to.equal(2);
  });

  it('软删后同一幂等键可以重新写入', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const application = await fastify.webhook.services.application.create(auth, { name: 'idem-reuse' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: application.id,
      name: 'ep',
      url: 'https://example.com/reuse',
      eventTypes: ['reuse.test']
    });
    const meta = { idempotencyKey: 'reuse-key', idempotencyEndpoint: 'message.create' };
    const payload = { applicationId: application.id, type: 'reuse.test', payload: { v: 1 } };

    const first = await fastify.webhook.services.message.create(auth, payload, meta);
    const record = await fastify.webhook.models.idempotency.findOne({ where: { key: 'reuse-key' } });
    await record.destroy();

    const second = await fastify.webhook.services.message.create(auth, payload, meta);
    expect(String(second.id)).to.not.equal(String(first.id));
    const alive = await fastify.webhook.models.idempotency.findOne({ where: { key: 'reuse-key' } });
    expect(alive).to.not.equal(null);
    expect(alive.deletedAt).to.equal(null);
  });
});
