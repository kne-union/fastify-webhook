'use strict';

/** @kne/fastify-task 执行脚本：OpenAPI 导入事件 */
module.exports = async (fastify, _taskOptions, { task }) => {
  const input = task.input || {};
  const namespace = input.namespace || 'webhook';
  const services = fastify[namespace].services;
  const auth = input.authenticatePayload || { tenantId: input.tenantId };
  let document = input.document;
  if (!document && input.documentRef) {
    document = services.eventType.takeImportDocument(input.documentRef);
  }
  return services.eventType.importOpenApiSync(auth, { document });
};
