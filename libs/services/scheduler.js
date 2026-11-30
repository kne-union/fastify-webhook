'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { services } = ctx;

  let timer = null;
  let running = false;

  /** 单次 tick，串行执行到期任务，避免并发重复投递 */
  const tick = async () => {
    if (running) {
      return { skipped: true, reason: 'previous tick still running' };
    }
    running = true;
    try {
      return await services.delivery.runDue(options.schedulerBatchSize || 100);
    } finally {
      running = false;
    }
  };

  const start = () => {
    if (timer || !options.schedulerInterval) {
      return;
    }
    timer = setInterval(() => {
      tick().catch(error => fastify.log?.error?.({ err: error }, 'webhook scheduler tick failed'));
    }, options.schedulerInterval);
    timer.unref?.();
  };

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  fastify.addHook('onReady', () => {
    start();
  });
  fastify.addHook('onClose', () => {
    stop();
  });

  fastify[options.name].services.scheduler = { tick, start, stop };
});
