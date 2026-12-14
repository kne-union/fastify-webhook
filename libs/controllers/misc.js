'use strict';

const { any, str, success, empty } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG_TRANSFORM = 'Webhook-变换脚本';
const TAG_OPS = 'Webhook-运维';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  // Transformation
  fastify.post(
    `${options.prefix}/transformation/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_TRANSFORM],
        summary: '保存变换脚本',
        description: '在沙箱中运行 JavaScript handler 修改请求',
        body: { type: 'object', properties: { endpointId: any('端点 ID'), code: str('脚本代码'), enabled: { type: 'boolean' }, variables: { type: 'object' } }, required: ['endpointId'] },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.transform.save(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/transformation/get`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG_TRANSFORM], summary: '获取变换脚本', description: '按端点获取变换脚本配置', querystring: { type: 'object', properties: { endpointId: any('端点 ID') }, required: ['endpointId'] } }
    },
    async request => services.transform.get(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/transformation/test`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_TRANSFORM],
        summary: '测试变换脚本',
        description: '用示例输入在沙箱中执行脚本，返回变换结果',
        body: { type: 'object', properties: { code: str('脚本代码'), input: { type: 'object' }, variables: { type: 'object' } }, required: ['code'] }
      }
    },
    async request => {
      const result = await services.transform.run(request.body.code, request.body.input || {}, request.body.variables || {});
      return { result };
    }
  );

  // 手动触发调度 tick
  fastify.post(
    `${options.prefix}/scheduler/tick`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG_OPS], summary: '手动触发重试调度', description: '扫描并执行所有到期的重试任务', response: success('执行完成', { type: 'object', additionalProperties: true }) }
    },
    async () => services.scheduler.tick()
  );

  // 保留清理
  fastify.post(
    `${options.prefix}/retention/cleanup`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG_OPS], summary: '手动执行保留清理', description: '清理超出保留期的 payload、过期幂等键与会话', response: success('清理完成', { type: 'object', additionalProperties: true }) }
    },
    async () => services.retention.cleanup()
  );

  // 环境管理（按 tenantId 隔离；空串=全局）
  fastify.post(
    `${options.prefix}/environment/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_OPS],
        summary: '创建环境',
        description: '创建顶层隔离环境（写入当前租户）',
        body: { type: 'object', properties: { name: str('名称'), region: str('区域'), uid: str('外部 ID'), settings: { type: 'object' } }, required: ['name'] },
        response: success('创建成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.environment.create(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/environment/list`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG_OPS], summary: '环境列表', description: '查询当前租户下的环境' }
    },
    async request => {
      const result = await services.environment.list(auth(request));
      const rows = Array.isArray(result) ? result : result.list || [];
      return { pageData: rows, totalCount: rows.length };
    }
  );

  fastify.post(
    `${options.prefix}/environment/save`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_OPS],
        summary: '保存环境设置',
        description: '更新当前租户下环境的名称、区域、外部 ID 与 settings',
        body: {
          type: 'object',
          properties: {
            id: any('ID'),
            name: str('名称'),
            region: str('区域'),
            uid: str('外部 ID'),
            settings: { type: 'object' }
          },
          required: ['id']
        },
        response: success('保存成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.environment.save(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/environment/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG_OPS], summary: '删除环境', description: '硬删除当前租户下的环境；若仍有应用绑定则拒绝', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.environment.remove(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/environment/export`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_OPS],
        summary: '导出环境快照',
        description: '导出环境下应用/端点/变换/channels；端点密钥仅占位 ***',
        body: { type: 'object', properties: { id: any('环境 ID') }, required: ['id'] },
        response: success('导出成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.environment.exportSnapshot(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/environment/import`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG_OPS],
        summary: '导入环境快照',
        description: '按 uid/name 创建或 upsert；新建端点重新生成密钥并在响应中一次性返回；dryRun 只报告计划',
        body: {
          type: 'object',
          properties: {
            snapshot: { type: 'object' },
            mode: { type: 'string', enum: ['create', 'upsert'] },
            targetEnvironmentId: any('目标环境 ID'),
            dryRun: { type: 'boolean' }
          },
          required: ['snapshot']
        },
        response: success('导入成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.environment.importSnapshot(auth(request), request.body)
  );
};
