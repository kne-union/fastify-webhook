'use strict';

const path = require('node:path');
const fp = require('fastify-plugin');

const SYNC_HARD_LIMIT = 500;
const TASKS_DIR = path.join(__dirname, '../tasks');
const TASK_TYPES = {
  recoverFailed: 'webhook.recover-failed',
  replayMissing: 'webhook.replay-missing',
  importOpenApi: 'webhook.import-openapi'
};

module.exports = fp(async (fastify, options) => {
  let appended = false;

  const getHostTask = () => fastify.task || null;

  /**
   * 注册 webhook 运维任务声明。
   * 需要 @kne/fastify-task>=3（有 append）；缺 append 时返回 false，由调用方回落同步。
   */
  const ensureAppended = async () => {
    const hostTask = getHostTask();
    if (!hostTask?.services?.create) {
      return false;
    }
    if (!hostTask.services.append) {
      fastify.log?.warn?.('fastify.task 无 append（需 @kne/fastify-task>=3），webhook 运维任务回落同步执行');
      return false;
    }
    if (appended) {
      return true;
    }
    await hostTask.services.append({
      name: 'webhook',
      dir: TASKS_DIR,
      tasks: {
        'recover-failed': { runnerType: 'system' },
        'replay-missing': { runnerType: 'system' },
        'import-openapi': { runnerType: 'system' }
      }
    });
    appended = true;
    return true;
  };

  const runOrEnqueue = async ({ type, authenticatePayload, input, estimateCount, syncRunner }) => {
    const hostTask = getHostTask();
    // append 失败（声明冲突、task 插件版本不匹配等）不能让请求 500，回落同步
    let canAsync = false;
    try {
      canAsync = await ensureAppended();
    } catch (err) {
      fastify.log?.warn?.({ err }, 'webhook 任务声明注册失败，回落同步执行');
    }
    if (canAsync && hostTask?.services?.create) {
      try {
        const tenantId = authenticatePayload?.tenantId;
        const task = await hostTask.services.create({
          type,
          runnerType: 'system',
          targetType: 'webhook',
          targetId: String(tenantId != null && tenantId !== '' ? tenantId : 'global'),
          input: Object.assign({}, input, {
            namespace: options.name,
            tenantId,
            authenticatePayload: { tenantId }
          })
        });
        return { taskId: task.id, status: task.status || 'pending', async: true };
      } catch (err) {
        fastify.log?.warn?.({ err }, 'webhook 异步任务创建失败，回落同步执行');
      }
    }

    const count = typeof estimateCount === 'function' ? await estimateCount() : Number(estimateCount) || 0;
    if (count > SYNC_HARD_LIMIT) {
      throw new Error(`同步执行上限为 ${SYNC_HARD_LIMIT}，当前约 ${count} 条，请挂载 @kne/fastify-task>=3 后重试`);
    }
    const result = await syncRunner();
    return Object.assign({}, result, { async: false });
  };

  fastify.addHook('onReady', () => {
    ensureAppended().catch(err => {
      fastify.log?.warn?.({ err }, 'webhook task append skipped');
    });
  });

  fastify[options.name].services.taskBridge = {
    SYNC_HARD_LIMIT,
    TASK_TYPES,
    TASKS_DIR,
    ensureAppended,
    runOrEnqueue,
    getHostTask
  };
});
