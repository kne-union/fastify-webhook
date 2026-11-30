const fp = require('fastify-plugin');
const path = require('node:path');

module.exports = fp(
  async (fastify, rawOptions) => {
    const options = Object.assign(
      {},
      {
        name: 'webhook',
        dbTableNamePrefix: 't_webhook_',
        prefix: '/api/v1/webhook',
        publicPrefix: '/api/v1/webhook',
        region: 'default',
        enableTransformations: true,
        transformTimeout: 1000,
        schedulerInterval: 1000,
        schedulerBatchSize: 100,
        // claim 后卡在 sending（崩溃 / 限流等待）超过该时长则回收为 retrying
        staleSendingTimeoutMs: 5 * 60 * 1000,
        autoDisable: true,
        allowPrivateUrl: false,
        timestampTolerance: 5 * 60 * 1000,
        // 生产默认关闭 alter sync，避免误改现网表结构；本地/测试显式传 true
        autoUpgrade: false,
        getTenantId: request => request.tenantId || request.tenantUserInfo?.tenantId || request.userInfo?.tenantId || '',
        getAuthenticate: () => [],
        onInbound: null,
        // kne-oidc 出站 Bearer：优先本函数；否则用 fastify.oidc.serviceClient.getServiceToken
        getOutboundAccessToken: null,
        oidc: null
      },
      rawOptions
    );

    if (typeof rawOptions.getTenantId !== 'function' && rawOptions.tenantId != null) {
      // 允许通过 tenantId 常量配置固定租户
      options.getTenantId = () => String(rawOptions.tenantId);
    }

    if (options.autoUpgrade) {
      fastify.addHook('onReady', async () => {
        await fastify.sequelize.instance.sync({ alter: true });
      });
    }

    // helpers 先注册：为 services 提供 context
    fastify.register(require('@kne/fastify-namespace'), {
      name: options.name,
      options,
      modules: [
        [
          'models',
          await fastify.sequelize.addModels(path.resolve(__dirname, './libs/models'), {
            prefix: options.dbTableNamePrefix
          })
        ],
        ['utils', path.resolve(__dirname, './libs/utils/index.js')],
        ['context', path.resolve(__dirname, './libs/helpers/context.js')],
        ['services', path.resolve(__dirname, './libs/services')],
        ['controllers', path.resolve(__dirname, './libs/controllers')]
      ]
    });
  },
  { name: 'fastify-webhook' }
);
