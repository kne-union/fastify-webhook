'use strict';

/** @kne/fastify-task 执行脚本：失败投递恢复 */
module.exports = async (fastify, _taskOptions, { task }) => {
  const input = task.input || {};
  const namespace = input.namespace || 'webhook';
  const auth = input.authenticatePayload || { tenantId: input.tenantId };
  return fastify[namespace].services.attempt.recoverFailedSync(auth, input);
};
