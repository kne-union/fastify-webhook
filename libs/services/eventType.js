'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, Op } = ctx;
  /** 小于该体积的 OpenAPI 文档直接随 task.input 落库，保证重试 / 多实例可用 */
  const IMPORT_DOC_INLINE_LIMIT = 64 * 1024;

  const create = async (authenticatePayload, data) => {
    if (!data.name) {
      throw new Error('事件类型名称不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = tenantWhere(authenticatePayload, { name: data.name });
    const existing = await models.eventType.findOne({ where });
    if (existing) {
      return existing;
    }
    return models.eventType.create({ ...data, tenantId, name: data.name });
  };

  const save = async (authenticatePayload, data) => {
    if (!data.id) {
      throw new Error('缺少事件类型 ID');
    }
    const record = await models.eventType.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('事件类型不存在');
    }
    ['displayName', 'description', 'descriptionTranslations', 'schema', 'examples', 'featureFlags', 'groupName', 'status'].forEach(key => {
      if (data[key] !== undefined) {
        record[key] = data[key];
      }
    });
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id }) => {
    await models.eventType.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    return {};
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload, {}, { includeGlobal: true });
    if (params.name) {
      where.name = { [Op.like]: `%${params.name}%` };
    }
    if (params.status) {
      where.status = params.status;
    }
    const { count, rows } = await models.eventType.findAndCountAll({ where, offset, limit, order: [['name', 'ASC']] });
    return { pageData: rows, totalCount: count };
  };

  /** 把全局事件目录复制到当前租户，供租户定制 */
  const copyToTenant = async (authenticatePayload, { id } = {}) => {
    if (!id) {
      throw new Error('缺少事件类型 ID');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const source = await models.eventType.findOne({
      where: tenantWhere(authenticatePayload, { id }, { includeGlobal: true })
    });
    if (!source) {
      throw new Error('事件类型不存在');
    }
    const existing = await models.eventType.findOne({
      where: tenantWhere(authenticatePayload, { name: source.name })
    });
    if (existing) {
      return existing;
    }
    const plain = source.get ? source.get({ plain: true }) : { ...source };
    const { id: ignoredId, tenantId: ignoredTenantId, createdAt, updatedAt, ...rest } = plain;
    return models.eventType.create({ ...rest, tenantId, status: 'active' });
  };

  const getCatalog = async (authenticatePayload, { lang, featureFlags = [] } = {}) => {
    const listResult = await list(authenticatePayload, { perPage: 500 });
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const resolved = new Map();
    listResult.pageData.forEach(item => {
      const current = resolved.get(item.name);
      if (!current || (item.tenantId === tenantId && current.tenantId !== tenantId)) {
        resolved.set(item.name, item);
      }
    });
    return [...resolved.values()]
      .filter(item => item.status === 'active')
      .filter(item => {
        if (!item.featureFlags || item.featureFlags.length === 0) {
          return true;
        }
        return item.featureFlags.some(flag => featureFlags.includes(flag));
      })
      .map(item => {
        const description = item.descriptionTranslations?.[lang] || item.description;
        return {
          name: item.name,
          displayName: item.displayName,
          description,
          schema: item.schema,
          examples: item.examples,
          groupName: item.groupName
        };
      });
  };

  // 异步任务只传 documentRef，避免 MB 级 OpenAPI 塞进 task.input JSON 列
  const importDocuments = new Map();
  const stashImportDocument = document => {
    const ref = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    importDocuments.set(ref, document);
    setTimeout(() => importDocuments.delete(ref), 60 * 60 * 1000).unref?.();
    return ref;
  };
  // 只读不删：任务失败重试依赖同一 ref；靠 60 分钟 TTL 清理。
  // 注意 Map 是进程内的，ref 只在创建它的实例有效——所以小文档走 input.document，大文档单实例可用。
  const takeImportDocument = ref => {
    if (!ref) return null;
    return importDocuments.get(ref) || null;
  };

  /** 从 OpenAPI 3.1 文档的 webhooks / x-webhooks 段导入事件类型（同步实现） */
  const importOpenApiSync = async (authenticatePayload, { document, documentRef } = {}) => {
    const resolved = document || (documentRef ? takeImportDocument(documentRef) : null);
    if (!resolved || typeof resolved !== 'object') {
      throw new Error('document 必须是 OpenAPI 对象');
    }
    const webhooks = resolved.webhooks || resolved['x-webhooks'] || {};
    const imported = [];
    for (const [name, definition] of Object.entries(webhooks)) {
      const post = definition?.post || {};
      const schema = post.requestBody?.content?.['application/json']?.schema || null;
      const description = post.description || post.summary || '';
      const extensions = Object.fromEntries(Object.entries(definition || {}).filter(([key]) => key.startsWith('x-webhook-')));
      imported.push(
        await create(authenticatePayload, {
          name,
          displayName: name,
          description,
          descriptionTranslations: {},
          schema,
          examples: (post.requestBody?.content?.['application/json']?.examples && Object.values(post.requestBody.content['application/json'].examples).map(item => item.value)) || [],
          featureFlags: extensions['x-webhook-feature-flags'] || [],
          groupName: extensions['x-webhook-group-name'] || null
        })
      );
    }
    return { imported: imported.length, events: imported.map(item => item.name) };
  };

  const importOpenApi = async (authenticatePayload, params = {}) => {
    const { taskBridge } = fastify[options.name].services;
    const document = params.document;
    const webhooks = document?.webhooks || document?.['x-webhooks'] || {};
    const estimate = Object.keys(webhooks).length;
    const serialized = document ? JSON.stringify(document) : '';
    // 小文档随 input 落库（跨进程 / 重试都可用）；只有大文档才退回进程内 ref
    const useRef = !!document && serialized.length > IMPORT_DOC_INLINE_LIMIT;
    const documentRef = useRef ? stashImportDocument(document) : null;
    return taskBridge.runOrEnqueue({
      type: taskBridge.TASK_TYPES.importOpenApi,
      authenticatePayload,
      input: useRef ? { documentRef } : { document },
      estimateCount: estimate,
      syncRunner: () => importOpenApiSync(authenticatePayload, { document })
    });
  };

  /** 按事件 Schema 生成 TS 类型定义字符串 */
  const generateTypes = async (authenticatePayload, { lang } = {}) => {
    const catalog = await getCatalog(authenticatePayload, { lang });
    const lines = ['// 自动生成的 Webhook 事件类型定义', ''];
    lines.push('export interface WebhookEventMap {');
    catalog.forEach(item => {
      const typeName = item.name.replace(/[^A-Za-z0-9_]/g, '_');
      lines.push(`  '${item.name}': ${typeName}Payload;`);
    });
    lines.push('}');
    lines.push('');
    catalog.forEach(item => {
      const typeName = item.name.replace(/[^A-Za-z0-9_]/g, '_');
      lines.push(`export interface ${typeName}Payload {`);
      lines.push('  [key: string]: unknown;');
      lines.push('}');
      lines.push('');
    });
    return { code: lines.join('\n'), typescript: lines.join('\n') };
  };

  fastify[options.name].services.eventType = {
    create,
    save,
    remove,
    list,
    copyToTenant,
    getCatalog,
    importOpenApi,
    importOpenApiSync,
    stashImportDocument,
    takeImportDocument,
    generateTypes
  };
});
