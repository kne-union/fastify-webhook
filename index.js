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

    // 业务层大量 throw new Error('xxx 不存在')，默认会被当成 500。
    // 统一按语义归一化状态码，5xx 不回显内部信息（细节只进日志）。
    // 注意：本包经 fastify-plugin 提升封装，setErrorHandler 会作用到宿主；
    // 非 webhook 前缀请求必须交回 previous，避免整站 5xx 日志都打成「webhook 服务内部错误」。
    const { resolveErrorStatus, serializeError, matchWebhookPath } = require('./libs/utils/error');
    const previousErrorHandler = fastify.errorHandler;
    const webhookPrefixes = [options.prefix, options.publicPrefix];
    fastify.setErrorHandler((error, request, reply) => {
      if (!matchWebhookPath(request.url, webhookPrefixes)) {
        if (typeof previousErrorHandler === 'function') {
          return previousErrorHandler(error, request, reply);
        }
        throw error;
      }
      const statusCode = resolveErrorStatus(error);
      if (statusCode >= 500) {
        request.log.error({ err: error }, 'webhook 服务内部错误');
      }
      reply.code(statusCode).send(serializeError(error, statusCode));
    });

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
