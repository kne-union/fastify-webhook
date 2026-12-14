'use strict';

const { expect } = require('chai');
const Fastify = require('fastify');

describe('@kne/fastify-webhook - OpenAPI x-mcp-deny', function () {
  this.timeout(15000);

  it('带 tags 的 HTTP 路由均声明 x-mcp-deny，禁止进入 MCP catalog', async () => {
    const routes = [];
    const app = Fastify({ logger: false });
    app.addHook('onRoute', route => {
      if (route.method !== 'HEAD') routes.push(route);
    });
    await app.register(require('@kne/fastify-sequelize'), {
      db: { dialect: 'sqlite', storage: ':memory:', logging: false }
    });
    if (!app.sequelize.syncPromise) {
      app.sequelize.syncPromise = Promise.resolve();
    }
    await app.register(require('../index'), {
      prefix: '/api/v1/webhook',
      publicPrefix: '/api/v1/webhook',
      tenantId: 'tenant_test',
      schedulerInterval: 0,
      retentionInterval: 0,
      autoload: false
    });
    await app.ready();

    const webhookRoutes = routes.filter(route => String(route.url || '').includes('webhook'));
    const missing = [];
    webhookRoutes.forEach(route => {
      const schema = route.schema || {};
      const name = `${route.method} ${route.url}`;
      if (!(schema.tags && schema.tags.length)) {
        return;
      }
      if (schema['x-mcp-deny'] !== true) {
        missing.push(name);
      }
    });

    await app.close();
    expect(webhookRoutes.length).to.be.greaterThan(0);
    expect(missing).to.deep.equal([]);
  });
});
