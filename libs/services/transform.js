'use strict';

const fp = require('fastify-plugin');
const vm = require('node:vm');
const { DEFAULT_TIMEOUT } = { DEFAULT_TIMEOUT: 1000 };

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, tenantWhere } = ctx;

  const enabled = () => options.enableTransformations !== false;

  /**
   * 在隔离的 vm 沙箱中执行变换脚本。
   * 禁用 require / process / 网络 / 文件系统，限制 CPU 时间。
   */
  const run = async (code, input, variables = {}) => {
    if (!code || !enabled()) {
      return input;
    }
    const sandbox = Object.create(null);
    sandbox.console = { log: () => {}, warn: () => {}, error: () => {} };
    sandbox.JSON = JSON;
    sandbox.Date = Date;
    sandbox.Math = Math;
    sandbox.String = String;
    sandbox.Number = Number;
    sandbox.Boolean = Boolean;
    sandbox.Array = Array;
    sandbox.Object = Object;
    sandbox.env = variables || {};
    // 不冻结对象：handler 需要修改 method/url/payload 等字段
    sandbox.webhook = JSON.parse(JSON.stringify(input || {}));

    const context = vm.createContext(sandbox, {
      codeGeneration: { strings: false, wasm: false }
    });

    const wrapped = `(function () { ${code}\n if (typeof handler === 'function') { return handler(webhook); } return webhook; })()`;
    const script = new vm.Script(wrapped, { filename: 'transformation.js' });
    const result = script.runInContext(context, { timeout: options.transformTimeout || DEFAULT_TIMEOUT });
    if (!result || typeof result !== 'object') {
      return input;
    }
    // 禁止覆盖只读字段
    const output = { ...input };
    // data/events 供 Sink 批次变换改写事件列表
    ['method', 'url', 'payload', 'body', 'headers', 'cancel', 'data', 'events'].forEach(key => {
      if (result[key] !== undefined) {
        output[key] = result[key];
      }
    });
    return output;
  };

  const runForEndpoint = async (tenantId, endpointId, input) => {
    if (!enabled()) {
      return null;
    }
    const record = await models.transformation.findOne({ where: tenantWhere({ tenantId }, { endpointId }) });
    if (!record || !record.enabled || !record.code) {
      return null;
    }
    return run(record.code, input, record.variables || {});
  };

  const save = async (authenticatePayload, data) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = tenantWhere(authenticatePayload, { endpointId: data.endpointId });
    const existing = await models.transformation.findOne({ where });
    if (existing) {
      existing.code = data.code || '';
      existing.enabled = data.enabled !== false;
      existing.variables = data.variables || {};
      await existing.save();
      return existing;
    }
    return models.transformation.create({
      tenantId,
      endpointId: data.endpointId,
      code: data.code || '',
      enabled: data.enabled !== false,
      variables: data.variables || {}
    });
  };

  const get = async (authenticatePayload, { endpointId }) => {
    const record = await models.transformation.findOne({ where: tenantWhere(authenticatePayload, { endpointId }) });
    if (!record) {
      return { code: '', enabled: false, variables: {} };
    }
    return { code: record.code, enabled: record.enabled, variables: record.variables };
  };

  fastify[options.name].services.transform = {
    enabled,
    run,
    runForEndpoint,
    save,
    get
  };
});
