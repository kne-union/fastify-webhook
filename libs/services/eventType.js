'use strict';

const fp = require('fastify-plugin');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, Op } = ctx;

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

  /** 从 OpenAPI 3.1 文档的 webhooks / x-webhooks 段导入事件类型 */
  const importOpenApi = async (authenticatePayload, { document }) => {
    if (!document || typeof document !== 'object') {
      throw new Error('document 必须是 OpenAPI 对象');
    }
    const webhooks = document.webhooks || document['x-webhooks'] || {};
    const imported = [];
    for (const [name, definition] of Object.entries(webhooks)) {
      const post = definition?.post || {};
      const schema = post.requestBody?.content?.['application/json']?.schema || null;
      const description = post.description || post.summary || '';
      const extensions = Object.fromEntries(
        Object.entries(definition || {}).filter(([key]) => key.startsWith('x-webhook-'))
      );
      imported.push(
        await create(authenticatePayload, {
          name,
          displayName: name,
          description,
          descriptionTranslations: {},
          schema,
          examples: (post.requestBody?.content?.['application/json']?.examples &&
            Object.values(post.requestBody.content['application/json'].examples).map(item => item.value)) || [],
          featureFlags: extensions['x-webhook-feature-flags'] || [],
          groupName: extensions['x-webhook-group-name'] || null
        })
      );
    }
    return { imported: imported.length, events: imported.map(item => item.name) };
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
    generateTypes
  };
});
