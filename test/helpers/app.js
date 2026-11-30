'use strict';

const Fastify = require('fastify');

const buildApp = async (overrides = {}) => {
  const fastify = Fastify({ logger: false });

  await fastify.register(require('@kne/fastify-sequelize'), {
    db: { dialect: 'sqlite', storage: ':memory:', logging: false }
  });

  if (!fastify.sequelize.syncPromise) {
    fastify.sequelize.syncPromise = Promise.resolve();
  }

  await fastify.register(
    require('../../index'),
    Object.assign(
      {
        prefix: '/api/v1/webhook',
        publicPrefix: '/api/v1/webhook',
        tenantId: 'tenant_test',
        schedulerInterval: 0,
        retentionInterval: 0,
        autoload: false
      },
      overrides
    )
  );

  await fastify.ready();
  // 内存 SQLite 需要显式建表
  await fastify.sequelize.instance.sync({ force: true });
  return fastify;
};

module.exports = { buildApp };
