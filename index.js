const fp = require('fastify-plugin');
const fs = require('node:fs');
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
        // 多实例共享限流窗口：{ consume(key, rate, windowMs) => 0 | waitMs }，如 Redis 实现
        throttleStore: null,
        // 并发同幂等键：后到请求等待既有请求写入结果的最长时间
        idempotencyInflightWaitMs: 2000,
        // 幂等占位超过该时长仍无结果，视为僵死（进程崩溃）并接管
        idempotencyStaleMs: 5 * 60 * 1000,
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

    // helpers / services 先注册到宿主命名空间（本包经 fp 提升封装，装饰器需对外可见）
    await fastify.register(require('@kne/fastify-namespace'), {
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
        ['services', path.resolve(__dirname, './libs/services')]
      ]
    });

    // HTTP 路由单独封装：在此作用域内 setErrorHandler，不影响宿主其它路由。
    // 控制器不再使用 fastify-plugin，避免路由被再次抬升到宿主导致 errorHandler 形同全局。
    await fastify.register(async function webhookHttpScope(scope) {
      const { resolveErrorStatus, serializeError } = require('./libs/utils/error');
      scope.setErrorHandler((error, request, reply) => {
        const statusCode = resolveErrorStatus(error);
        if (statusCode >= 500) {
          request.log.error({ err: error }, 'webhook 服务内部错误');
        }
        reply.code(statusCode).send(serializeError(error, statusCode));
      });

      const controllersDir = path.resolve(__dirname, './libs/controllers');
      const controllerFiles = fs
        .readdirSync(controllersDir)
        .filter(name => name.endsWith('.js') && !name.startsWith('_'))
        .sort();
      // 直接调用而非 scope.register(..., options)：options.prefix 会被 Fastify 当成封装前缀，
      // 与控制器内 `${options.prefix}/...` 叠成双前缀。
      for (const file of controllerFiles) {
        await require(path.join(controllersDir, file))(scope, options);
      }
    });
  },
  { name: 'fastify-webhook' }
);
