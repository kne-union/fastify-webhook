'use strict';

const fp = require('fastify-plugin');
const { generateSecret } = require('../utils/signature');

const SNAPSHOT_VERSION = 1;

module.exports = fp(async (fastify, options) => {
  const { models, utils, tenantWhere, Op } = fastify[options.name].context;

  const create = async (authenticatePayload, data = {}) => {
    if (!data.name) {
      throw new Error('环境名称不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const payload = {
      tenantId,
      name: data.name,
      region: data.region || 'default',
      uid: data.uid,
      settings: data.settings || {}
    };
    if (payload.uid) {
      const exists = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { uid: payload.uid }) });
      if (exists) {
        throw new Error('环境外部 ID 已存在');
      }
    }
    return models.environment.create(payload);
  };

  const list = async authenticatePayload => {
    const rows = await models.environment.findAll({
      where: tenantWhere(authenticatePayload),
      order: [['createdAt', 'DESC']]
    });
    return { list: rows };
  };

  const save = async (authenticatePayload, data = {}) => {
    if (data.id == null) {
      throw new Error('缺少环境 ID');
    }
    const record = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('环境不存在');
    }
    if (data.name !== undefined) record.name = data.name;
    if (data.region !== undefined) record.region = data.region;
    if (data.uid !== undefined) record.uid = data.uid;
    if (data.settings !== undefined) record.settings = data.settings;
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id } = {}) => {
    if (id == null) {
      throw new Error('缺少环境 ID');
    }
    const record = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!record) {
      throw new Error('环境不存在');
    }
    const appCount = await models.application.count({
      where: tenantWhere(authenticatePayload, { environmentId: record.id })
    });
    if (appCount > 0) {
      throw new Error(`环境下仍有 ${appCount} 个应用，无法删除`);
    }
    await record.destroy();
    return {};
  };

  const plainOf = record => (record.get ? record.get({ plain: true }) : Object.assign({}, record));

  /** 导出环境快照：应用 / 端点 / 变换 / channels；密钥仅占位 */
  const exportSnapshot = async (authenticatePayload, { id } = {}) => {
    if (id == null) {
      throw new Error('缺少环境 ID');
    }
    const environment = await models.environment.findOne({ where: tenantWhere(authenticatePayload, { id }) });
    if (!environment) {
      throw new Error('环境不存在');
    }
    const envPlain = plainOf(environment);
    const applications = await models.application.findAll({
      where: tenantWhere(authenticatePayload, { environmentId: environment.id }),
      order: [['createdAt', 'ASC']]
    });
    const appIds = applications.map(item => item.id);
    const endpoints =
      appIds.length === 0
        ? []
        : await models.endpoint.findAll({
            where: tenantWhere(authenticatePayload, { applicationId: { [Op.in]: appIds } }),
            order: [['createdAt', 'ASC']]
          });
    const endpointIds = endpoints.map(item => item.id);
    const transformations =
      endpointIds.length === 0
        ? []
        : await models.transformation.findAll({
            where: tenantWhere(authenticatePayload, { endpointId: { [Op.in]: endpointIds } })
          });
    const channels =
      appIds.length === 0
        ? []
        : await models.channel.findAll({
            where: tenantWhere(authenticatePayload, { applicationId: { [Op.in]: appIds } }),
            order: [['createdAt', 'ASC']]
          });

    const appById = Object.fromEntries(applications.map(item => [String(item.id), plainOf(item)]));
    const endpointKey = endpoint => {
      const app = appById[String(endpoint.applicationId)];
      return {
        applicationUid: app?.uid || null,
        applicationName: app?.name || null,
        uid: endpoint.uid || null,
        name: endpoint.name || null
      };
    };

    return {
      version: SNAPSHOT_VERSION,
      exportedAt: new Date().toISOString(),
      environment: {
        name: envPlain.name,
        region: envPlain.region,
        uid: envPlain.uid,
        settings: envPlain.settings || {}
      },
      applications: applications.map(item => {
        const plain = plainOf(item);
        return {
          uid: plain.uid || null,
          name: plain.name,
          description: plain.description || null,
          throttleRate: plain.throttleRate,
          region: plain.region,
          status: plain.status,
          metadata: plain.metadata || {}
        };
      }),
      endpoints: endpoints.map(item => {
        const plain = plainOf(item);
        const key = endpointKey(plain);
        return {
          ...key,
          direction: plain.direction,
          type: plain.type,
          kind: plain.kind,
          url: plain.url,
          secret: '***',
          eventTypes: plain.eventTypes || [],
          channels: plain.channels || [],
          headers: plain.headers || {},
          throttleRate: plain.throttleRate,
          status: plain.status,
          rate: plain.rate,
          options: plain.options || {},
          description: plain.description || null,
          metadata: plain.metadata || {}
        };
      }),
      transformations: transformations.map(item => {
        const plain = plainOf(item);
        const endpoint = endpoints.find(ep => String(ep.id) === String(plain.endpointId));
        return {
          ...endpointKey(endpoint ? plainOf(endpoint) : {}),
          code: plain.code,
          enabled: !!plain.enabled,
          variables: plain.variables || {}
        };
      }),
      channels: channels.map(item => {
        const plain = plainOf(item);
        const app = appById[String(plain.applicationId)];
        return {
          applicationUid: app?.uid || null,
          applicationName: app?.name || null,
          name: plain.name,
          description: plain.description || null
        };
      })
    };
  };

  const matchApp = (apps, item) => {
    if (item.uid) {
      const byUid = apps.find(app => app.uid && String(app.uid) === String(item.uid));
      if (byUid) return byUid;
    }
    if (item.name) {
      return apps.find(app => String(app.name) === String(item.name));
    }
    return null;
  };

  const matchEndpoint = (endpoints, item, applicationId) => {
    const scoped = endpoints.filter(ep => String(ep.applicationId) === String(applicationId));
    if (item.uid) {
      const byUid = scoped.find(ep => ep.uid && String(ep.uid) === String(item.uid));
      if (byUid) return byUid;
    }
    if (item.name) {
      return scoped.find(ep => String(ep.name || '') === String(item.name || ''));
    }
    if (item.url) {
      return scoped.find(ep => String(ep.url || '') === String(item.url || ''));
    }
    return null;
  };

  /**
   * uid 已被占用时换一个新 uid。
   * 快照克隆（create 模式）在同一租户内会与源环境同名 uid 撞唯一键，
   * 这里让位而不是让整次导入失败。
   */
  const pickFreeUid = async (model, uid) => {
    if (!uid) {
      return { uid: null };
    }
    const clash = await model.findOne({ where: { uid } });
    if (!clash) {
      return { uid };
    }
    return { uid: `${uid}-${utils.generateToken(4)}`, remappedFrom: uid };
  };

  /** 导入环境快照；新建端点重新生成密钥并在响应中一次性返回 */
  const importSnapshot = async (authenticatePayload, params = {}) => {
    const snapshot = params.snapshot;
    if (!snapshot || typeof snapshot !== 'object') {
      throw new Error('缺少 snapshot');
    }
    const mode = params.mode === 'upsert' ? 'upsert' : 'create';
    const dryRun = !!params.dryRun;
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const envMeta = snapshot.environment || {};
    if (!envMeta.name && !params.targetEnvironmentId) {
      throw new Error('快照缺少环境名称');
    }

    const plan = {
      environment: { action: 'create' },
      applications: [],
      endpoints: [],
      transformations: [],
      channels: []
    };

    let targetEnv = null;
    if (params.targetEnvironmentId != null) {
      targetEnv = await models.environment.findOne({
        where: tenantWhere(authenticatePayload, { id: params.targetEnvironmentId })
      });
      if (!targetEnv) {
        throw new Error('目标环境不存在');
      }
      plan.environment = { action: 'reuse', id: targetEnv.id, name: targetEnv.name };
    } else if (mode === 'upsert' && envMeta.uid) {
      targetEnv = await models.environment.findOne({
        where: tenantWhere(authenticatePayload, { uid: envMeta.uid })
      });
      if (targetEnv) {
        plan.environment = { action: 'update', id: targetEnv.id, name: targetEnv.name };
      }
    }

    if (!targetEnv && !dryRun) {
      const envUid = await pickFreeUid(models.environment, envMeta.uid);
      targetEnv = await create(authenticatePayload, {
        name: envMeta.name,
        region: envMeta.region || 'default',
        uid: envUid.uid,
        settings: envMeta.settings || {}
      });
      plan.environment = {
        action: 'create',
        id: targetEnv.id,
        name: targetEnv.name,
        ...(envUid.remappedFrom ? { uid: envUid.uid, remappedFrom: envUid.remappedFrom } : {})
      };
    } else if (!targetEnv && dryRun) {
      plan.environment = { action: 'create', name: envMeta.name };
    } else if (targetEnv && plan.environment.action === 'update' && !dryRun) {
      targetEnv = await save(authenticatePayload, {
        id: targetEnv.id,
        name: envMeta.name || targetEnv.name,
        region: envMeta.region || targetEnv.region,
        settings: envMeta.settings != null ? envMeta.settings : targetEnv.settings
      });
    }

    const existingApps = targetEnv ? await models.application.findAll({ where: tenantWhere(authenticatePayload, { environmentId: targetEnv.id }) }) : [];
    const appIdByKey = {};
    const secrets = [];

    for (const appItem of snapshot.applications || []) {
      const existing = matchApp(existingApps, appItem);
      const key = appItem.uid || appItem.name;
      if (existing && mode === 'create') {
        plan.applications.push({ action: 'skip', reason: 'exists', name: appItem.name, uid: appItem.uid });
        appIdByKey[key] = existing.id;
        continue;
      }
      if (existing && mode === 'upsert') {
        plan.applications.push({ action: 'update', name: appItem.name, uid: appItem.uid, id: existing.id });
        appIdByKey[key] = existing.id;
        if (!dryRun) {
          existing.name = appItem.name || existing.name;
          existing.description = appItem.description != null ? appItem.description : existing.description;
          existing.throttleRate = appItem.throttleRate != null ? appItem.throttleRate : existing.throttleRate;
          existing.region = appItem.region != null ? appItem.region : existing.region;
          existing.status = appItem.status || existing.status;
          existing.metadata = appItem.metadata != null ? appItem.metadata : existing.metadata;
          await existing.save();
        }
        continue;
      }
      const appUid = await pickFreeUid(models.application, appItem.uid);
      plan.applications.push({
        action: 'create',
        name: appItem.name,
        uid: appUid.uid,
        ...(appUid.remappedFrom ? { remappedFrom: appUid.remappedFrom } : {})
      });
      if (!dryRun) {
        const created = await models.application.create({
          tenantId,
          environmentId: targetEnv.id,
          uid: appUid.uid,
          name: appItem.name,
          description: appItem.description || null,
          throttleRate: appItem.throttleRate,
          region: appItem.region || targetEnv.region || 'default',
          status: appItem.status || 'active',
          metadata: appItem.metadata || {}
        });
        appIdByKey[key] = created.id;
        existingApps.push(created);
      }
    }

    const resolveAppId = item => {
      if (item.applicationUid && appIdByKey[item.applicationUid]) {
        return appIdByKey[item.applicationUid];
      }
      if (item.applicationName && appIdByKey[item.applicationName]) {
        return appIdByKey[item.applicationName];
      }
      const app = matchApp(existingApps, { uid: item.applicationUid, name: item.applicationName });
      return app ? app.id : null;
    };

    const importAppIds = [...new Set(existingApps.map(item => item.id).concat(Object.values(appIdByKey)))];
    const allEndpoints =
      targetEnv && importAppIds.length
        ? await models.endpoint.findAll({
            where: tenantWhere(authenticatePayload, { applicationId: { [Op.in]: importAppIds } })
          })
        : [];

    for (const epItem of snapshot.endpoints || []) {
      const applicationId = resolveAppId(epItem);
      if (!applicationId && !dryRun) {
        plan.endpoints.push({ action: 'skip', reason: 'missing-application', name: epItem.name, uid: epItem.uid });
        continue;
      }
      const existing = applicationId ? matchEndpoint(allEndpoints, epItem, applicationId) : null;
      if (existing && mode === 'create') {
        plan.endpoints.push({ action: 'skip', reason: 'exists', name: epItem.name, uid: epItem.uid });
        continue;
      }
      const endpointPayload = {
        name: epItem.name,
        url: epItem.url,
        direction: epItem.direction || 'outbound',
        type: epItem.type || 'http',
        kind: epItem.kind || 'http',
        eventTypes: epItem.eventTypes || [],
        channels: epItem.channels || [],
        headers: epItem.headers || {},
        throttleRate: epItem.throttleRate,
        status: epItem.status || 'active',
        rate: epItem.rate,
        options: epItem.options || {},
        description: epItem.description || null,
        metadata: epItem.metadata || {},
        uid: epItem.uid || null
      };
      if (existing && mode === 'upsert') {
        plan.endpoints.push({ action: 'update', name: epItem.name, uid: epItem.uid, id: existing.id });
        if (!dryRun) {
          Object.assign(existing, endpointPayload);
          await existing.save();
        }
        continue;
      }
      // endpoint.uid 全局唯一（入站公共入口按 uid 路由），跨环境克隆同一份快照时
      // 原 uid 一定被源端点占着，必须让位否则导入会直接撞唯一键
      const epUid = await pickFreeUid(models.endpoint, endpointPayload.uid);
      plan.endpoints.push({
        action: 'create',
        name: epItem.name,
        uid: epUid.uid,
        ...(epUid.remappedFrom ? { remappedFrom: epUid.remappedFrom } : {})
      });
      if (!dryRun) {
        const secret = generateSecret();
        const created = await models.endpoint.create({
          tenantId,
          applicationId,
          ...endpointPayload,
          uid: epUid.uid,
          secret
        });
        allEndpoints.push(created);
        secrets.push({
          endpointId: created.id,
          endpointUid: created.uid,
          endpointName: created.name,
          applicationId,
          secret
        });
      }
    }

    for (const channelItem of snapshot.channels || []) {
      const applicationId = resolveAppId(channelItem);
      if (!applicationId && !dryRun) {
        plan.channels.push({ action: 'skip', reason: 'missing-application', name: channelItem.name });
        continue;
      }
      const existing =
        applicationId &&
        (await models.channel.findOne({
          where: tenantWhere(authenticatePayload, { applicationId, name: channelItem.name })
        }));
      if (existing && mode === 'create') {
        plan.channels.push({ action: 'skip', reason: 'exists', name: channelItem.name });
        continue;
      }
      if (existing && mode === 'upsert') {
        plan.channels.push({ action: 'update', name: channelItem.name, id: existing.id });
        if (!dryRun) {
          existing.description = channelItem.description != null ? channelItem.description : existing.description;
          await existing.save();
        }
        continue;
      }
      plan.channels.push({ action: 'create', name: channelItem.name });
      if (!dryRun) {
        await models.channel.create({
          tenantId,
          applicationId,
          name: channelItem.name,
          description: channelItem.description || null
        });
      }
    }

    for (const tfItem of snapshot.transformations || []) {
      const applicationId = resolveAppId(tfItem);
      const endpointsForApp = allEndpoints.filter(ep => String(ep.applicationId) === String(applicationId));
      const endpoint = applicationId ? matchEndpoint(endpointsForApp, tfItem, applicationId) : null;
      if (!endpoint && !dryRun) {
        plan.transformations.push({ action: 'skip', reason: 'missing-endpoint', name: tfItem.name || tfItem.uid });
        continue;
      }
      if (dryRun && !endpoint) {
        plan.transformations.push({ action: 'create', endpointUid: tfItem.uid, endpointName: tfItem.name });
        continue;
      }
      const existing = await models.transformation.findOne({
        where: tenantWhere(authenticatePayload, { endpointId: endpoint.id })
      });
      if (existing) {
        plan.transformations.push({ action: mode === 'create' ? 'skip' : 'update', endpointId: endpoint.id });
        if (!dryRun && mode === 'upsert') {
          existing.code = tfItem.code;
          existing.enabled = !!tfItem.enabled;
          existing.variables = tfItem.variables || {};
          await existing.save();
        }
        continue;
      }
      plan.transformations.push({ action: 'create', endpointId: endpoint.id });
      if (!dryRun) {
        await models.transformation.create({
          tenantId,
          endpointId: endpoint.id,
          code: tfItem.code || '',
          enabled: !!tfItem.enabled,
          variables: tfItem.variables || {}
        });
      }
    }

    return {
      dryRun,
      mode,
      environmentId: targetEnv ? targetEnv.id : null,
      plan,
      secrets: dryRun ? [] : secrets
    };
  };

  fastify[options.name].services.environment = {
    create,
    list,
    save,
    remove,
    exportSnapshot,
    importSnapshot
  };
});
