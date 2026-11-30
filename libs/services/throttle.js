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
  const effectiveRate = async (endpoint) => {
    if (endpoint.throttleRate != null) {
      return endpoint.throttleRate;
    }
    const application = await fastify[options.name].models.application.findOne({
      where: { tenantId: endpoint.tenantId, id: endpoint.applicationId }
    });
    return application?.throttleRate || 0;
  };

  /** 等待直到可以投递（异步节流） */
  const waitForSlot = async (endpoint, application) => {
    const rate = endpoint.throttleRate != null ? endpoint.throttleRate : application?.throttleRate;
    if (!rate || rate <= 0) {
      return;
    }
    let wait = consume(`endpoint:${endpoint.id}`, rate);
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

  fastify[options.name].services.throttle = { consume, effectiveRate, waitForSlot, reset };
});
