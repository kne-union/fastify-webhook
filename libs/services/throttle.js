'use strict';

const fp = require('fastify-plugin');

/**
 * 平滑限流：以滑动窗口统计每个应用/端点最近 1 秒的投递数。
 * rate <= 0 表示不限流。返回需要等待的毫秒数（0 表示可直接投递）。
 */
module.exports = fp(async (fastify, options) => {
  const windows = new Map(); // key -> [{ ts, count }]

  const prune = (entries, now) => entries.filter(item => now - item.ts < 1000);

  const consume = (key, rate) => {
    if (!rate || rate <= 0) {
      return 0;
    }
    const now = Date.now();
    let entries = prune(windows.get(key) || [], now);
    const current = entries.reduce((sum, item) => sum + item.count, 0);
    if (current >= rate) {
      // 需要等待到窗口中最早记录滑出
      const oldest = entries.length ? entries[0].ts : now;
      return Math.max(1, 1000 - (now - oldest));
    }
    entries.push({ ts: now, count: 1 });
    windows.set(key, entries);
    return 0;
  };

  /** 计算端点的有效限流：端点级覆盖应用级 */
  const effectiveRate = async endpoint => {
    if (endpoint.throttleRate != null) {
      return endpoint.throttleRate;
    }
    const application = await fastify[options.name].models.application.findOne({
      where: { tenantId: endpoint.tenantId, id: endpoint.applicationId }
    });
    return application?.throttleRate || 0;
  };

  /**
   * 解析限流的计数维度：端点级按端点、应用级按应用（多端点共用一个窗口）。
   * 返回 null 表示不限流。
   */
  const resolveScope = (endpoint, application) => {
    if (endpoint.throttleRate != null) {
      if (endpoint.throttleRate <= 0) {
        return null;
      }
      return { key: `endpoint:${endpoint.id}`, rate: endpoint.throttleRate };
    }
    const rate = application?.throttleRate;
    if (!rate || rate <= 0) {
      return null;
    }
    return { key: `application:${application?.id || endpoint.applicationId}`, rate };
  };

  /**
   * 申请一个投递槽位：返回 0 表示拿到，>0 表示需要等待的毫秒数。
   * 端点级限流按端点计数；应用级限流必须按应用计数，否则一个应用挂多个端点时
   * 实际吞吐会被放大成「端点数 × 速率」。
   *
   * 进程内窗口在多实例部署下各算各的（N 个实例 = N 倍速率），
   * 需要全局准确限流时传入 `options.throttleStore`（如 Redis 实现的
   * `{ consume(key, rate, windowMs) => 0 | waitMs }`），这里会优先委托给它。
   */
  const acquire = async (endpoint, application) => {
    const scope = resolveScope(endpoint, application);
    if (!scope) {
      return 0;
    }
    const store = options.throttleStore;
    if (store && typeof store.consume === 'function') {
      const wait = Number(await store.consume(scope.key, scope.rate, 1000));
      return Number.isFinite(wait) && wait > 0 ? wait : 0;
    }
    return consume(scope.key, scope.rate);
  };

  /** 等待直到可以投递（异步节流） */
  const waitForSlot = async (endpoint, application) => {
    const wait = await acquire(endpoint, application);
    if (wait > 0) {
      await new Promise(resolve => setTimeout(resolve, Math.min(wait, 5000)));
    }
  };

  const reset = key => {
    if (key) {
      windows.delete(key);
    } else {
      windows.clear();
    }
  };

  fastify[options.name].services.throttle = { consume, acquire, resolveScope, effectiveRate, waitForSlot, reset };
});
