'use strict';

const fp = require('fastify-plugin');

/**
 * FIFO 端点严格顺序：同一 endpoint 内，按 message 创建顺序（attempt id）串行投递。
 * 只有当前最小的未完成 attempt 才能投递，其余返回 false 等待下一轮调度。
 */
module.exports = fp(async (fastify, options) => {
  const { models, Op } = fastify[options.name].context;

  /** 判断该 attempt 是否是端点上最早的未完成项 */
  const acquire = async (attempt) => {
    const head = await models.attempt.findOne({
      where: {
        endpointId: attempt.endpointId,
        status: { [Op.in]: ['pending', 'retrying', 'sending'] },
        id: { [Op.lt]: attempt.id }
      },
      order: [['id', 'ASC']]
    });
    return !head;
  };

  /** attempt 进入终态后无需显式释放：下一轮调度会重新计算 head */
  const release = async () => {};

  /** 批量变换输入：FIFO 每次投递一批事件 */
  const batchTransformInput = (messages) => ({
    events: messages.map(message => ({ payload: message.payload, eventType: message.type }))
  });

  fastify[options.name].services.fifo = { acquire, release, batchTransformInput };
});
