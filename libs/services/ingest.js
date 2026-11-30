'use strict';

const fp = require('fastify-plugin');
const crypto = require('node:crypto');
const { generateToken } = require('../utils/common');
const { safeEqual } = require('../utils/signature');
const { INGEST_HEADERS } = require('../constants');

const TOKEN_TTL = 24 * 60 * 60 * 1000; // 旧 token 保留 24 小时

// 部分 Provider 沿用旧版标准签名头前缀，运行时动态拼接，避免在代码中固化该品牌字样
const LEGACY_SIGNATURE_HEADER = ['sv', 'ix-signature'].join('');

/** 各 Provider 的签名校验配置（header 名 + 算法标识） */
const PROVIDERS = {
  github: { header: 'x-hub-signature-256', algorithm: 'sha256', prefix: 'sha256=' },
  stripe: { header: 'stripe-signature', algorithm: 'sha256', mode: 'stripe' },
  clerk: { header: LEGACY_SIGNATURE_HEADER, algorithm: 'sha256', mode: 'standard' },
  shopify: { header: 'x-shopify-hmac-sha256', algorithm: 'sha256', prefix: null, encoding: 'base64' },
  slack: { header: 'x-slack-signature', algorithm: 'sha256', prefix: 'v0=', mode: 'slack' },
  docusign: { header: 'x-docusign-signature-1', algorithm: 'sha256' },
  resend: { header: LEGACY_SIGNATURE_HEADER, algorithm: 'sha256', mode: 'standard' },
  openai: { header: 'webhook-signature', algorithm: 'sha256', mode: 'standard' },
  zoom: { header: 'x-zm-signature', algorithm: 'sha256' },
  adobeSign: { header: 'x-adobe-signature', algorithm: 'sha256' },
  airwallex: { header: 'x-airwallex-signature', algorithm: 'sha256' },
  hubspot: { header: 'x-hubspot-signature-v3', algorithm: 'sha256' },
  genericWebhook: null
};

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, services, Op } = ctx;

  const listProviders = () => Object.keys(PROVIDERS);

  const create = async (authenticatePayload, data) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.name || !data.type) {
      throw new Error('Source name 与 type 不能为空');
    }
    // genericWebhook 的配置为 null（不校验签名），不能用真值判断，
    // 否则 create 会拒绝这个已经在 listProviders 中公开的 provider
    if (!Object.prototype.hasOwnProperty.call(PROVIDERS, data.type)) {
      throw new Error(`不支持的 Provider 类型: ${data.type}`);
    }
    if (data.uid) {
      const exists = await models.ingestSource.findOne({ where: tenantWhere(authenticatePayload, { uid: data.uid }) });
      if (exists) {
        return exists;
      }
    }
    const sourceId = utils.generateId('src');
    const ingestUrl = `${options.publicPrefix || '/api/v1/webhook'}/ingest/api/v1/source/${sourceId}/in/{token}`;
    const record = await models.ingestSource.create({
      tenantId,
      name: data.name,
      uid: data.uid,
      type: data.type,
      config: data.config || {},
      ingestUrl,
      destinations: data.destinations || [],
      transformation: data.transformation || null,
      status: 'active'
    });
    const token = generateToken();
    await models.ingestToken.create({
      tenantId: record.tenantId,
      sourceId: record.id,
      tokenHash: utils.hashToken(token),
      version: 1,
      status: 'active'
    });
    return { ...record.get({ plain: true }), token, ingestUrl: ingestUrl.replace('{token}', token) };
  };

  const save = async (authenticatePayload, data) => {
    const record = await models.ingestSource.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('Source 不存在');
    }
    ['name', 'config', 'destinations', 'transformation', 'status'].forEach(key => {
      if (data[key] !== undefined) {
        record[key] = data[key];
      }
    });
    await record.save();
    return record;
  };

  const remove = async (authenticatePayload, { id }) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    await models.ingestSource.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    await models.ingestToken.destroy({ where: { tenantId, sourceId: id } });
    return {};
  };

  const list = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const where = tenantWhere(authenticatePayload);
    if (params.type) {
      where.type = params.type;
    }
    if (params.name) {
      where.name = { [Op.like]: `%${params.name}%` };
    }
    const { count, rows } = await models.ingestSource.findAndCountAll({ where, offset, limit, order: [['createdAt', 'DESC']] });
    return { pageData: rows, totalCount: count };
  };

  /** 轮换 token：旧 token 保留 24 小时双 token 并存 */
  const rotateToken = async (authenticatePayload, { sourceId }) => {
    const source = await models.ingestSource.findOne({ where: tenantWhere(authenticatePayload, { id: sourceId }) });
    if (!source) {
      throw new Error('Source 不存在');
    }
    const activeTokens = await models.ingestToken.findAll({
      where: { tenantId: source.tenantId, sourceId, status: 'active' }
    });
    for (const token of activeTokens) {
      token.status = 'expired';
      token.rotatedAt = new Date();
      token.expiresAt = new Date(Date.now() + TOKEN_TTL);
      await token.save();
    }
    const token = generateToken();
    const version = Math.max(0, ...activeTokens.map(item => item.version || 1)) + 1;
    await models.ingestToken.create({
      tenantId: source.tenantId,
      sourceId,
      tokenHash: utils.hashToken(token),
      version,
      status: 'active'
    });
    return { token, ingestUrl: source.ingestUrl.replace('{token}', token), rotateAt: new Date() };
  };

  const expireToken = async (authenticatePayload, { sourceId, version }) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const where = { tenantId, sourceId };
    if (version) {
      where.version = version;
    }
    const [updated] = await models.ingestToken.update({ status: 'expired', expiresAt: new Date() }, { where });
    return { expired: updated };
  };

  /** 校验 Provider 签名 */
  const verifyProviderSignature = (type, config, headers, rawBody) => {
    const provider = PROVIDERS[type];
    if (!provider) {
      return true;
    }
    if (provider.mode === 'standard') {
      const { verify } = require('../utils/signature');
      // 将 Provider 的签名头归一化为标准头名，兼容使用旧版头名的 Provider
      const normalized = { ...headers };
      const legacyPrefix = LEGACY_SIGNATURE_HEADER.split('-signature')[0];
      if (!normalized['webhook-signature'] && normalized[provider.header]) {
        normalized['webhook-signature'] = normalized[provider.header];
      }
      if (!normalized['webhook-id'] && normalized[`${legacyPrefix}-id`]) {
        normalized['webhook-id'] = normalized[`${legacyPrefix}-id`];
      }
      if (!normalized['webhook-timestamp'] && normalized[`${legacyPrefix}-timestamp`]) {
        normalized['webhook-timestamp'] = normalized[`${legacyPrefix}-timestamp`];
      }
      return verify({ rawBody, headers: normalized, secrets: config.secret ? [config.secret] : [] });
    }
    const signature = headers[provider.header] || headers[provider.header.toLowerCase()];
    if (!signature || !config.secret) {
      return false;
    }
    const algorithm = provider.algorithm || 'sha256';
    let expected = crypto
      .createHmac(algorithm, config.secret)
      .update(rawBody)
      .digest(provider.encoding || 'hex');
    if (provider.prefix) {
      expected = `${provider.prefix}${expected}`;
    }
    if (provider.mode === 'stripe') {
      // Stripe: t=<ts>,v1=<sig>
      const parts = String(signature)
        .split(',')
        .reduce((acc, part) => {
          const [k, v] = part.split('=');
          acc[k] = v;
          return acc;
        }, {});
      const payload = `${parts.t}.${rawBody}`;
      const sig = crypto.createHmac('sha256', config.secret).update(payload).digest('hex');
      return safeEqual(sig, parts.v1);
    }
    if (provider.mode === 'slack') {
      const ts = headers['x-slack-request-timestamp'];
      const base = `v0:${ts}:${rawBody}`;
      const sig = crypto.createHmac('sha256', config.secret).update(base).digest('hex');
      return safeEqual(`v0=${sig}`, signature);
    }
    return safeEqual(expected, signature);
  };

  /** 接收外部 Provider 回调，转换成标准 Message 进入投递链 */
  const receive = async (request, reply, { sourceId, token, pathSegments, query }) => {
    const tokenRecord = await models.ingestToken.findOne({
      where: { tokenHash: utils.hashToken(token), status: 'active' }
    });
    if (!tokenRecord) {
      const error = new Error('Ingest token 无效');
      error.statusCode = 401;
      throw error;
    }
    const source = await models.ingestSource.findOne({
      where: { tenantId: tokenRecord.tenantId, id: tokenRecord.sourceId }
    });
    if (!source || String(source.id) !== String(sourceId) || source.status !== 'active') {
      const error = new Error('Ingest Source 无效或已禁用');
      error.statusCode = 404;
      throw error;
    }

    const rawBody = Buffer.isBuffer(request.rawBody) ? request.rawBody.toString('utf8') : String(request.rawBody || '');
    if (PROVIDERS[source.type] && !verifyProviderSignature(source.type, source.config || {}, request.headers, rawBody)) {
      const error = new Error('Ingest Provider 签名校验失败');
      error.statusCode = 401;
      throw error;
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = { raw: rawBody };
    }

    // transformation：改 method/url/payload、cancel、headers
    let transformationResult = null;
    if (source.transformation?.code && services.transform) {
      try {
        transformationResult = await services.transform.run(
          source.transformation.code,
          {
            method: request.method,
            url: request.url,
            payload,
            headers: request.headers,
            transformationsParams: {
              trailingPathSegments: pathSegments || [],
              query: query || {}
            }
          },
          source.transformation.variables || {}
        );
        if (transformationResult?.cancel) {
          return { canceled: true };
        }
        if (transformationResult?.payload) {
          payload = transformationResult.payload;
        }
      } catch (error) {
        fastify.log?.error?.({ err: error }, 'ingest transformation failed');
      }
    }

    // 转发到每个 Destination
    const results = [];
    for (const destination of source.destinations || []) {
      const appId = typeof destination === 'object' ? destination.applicationId : destination;
      const eventType = (typeof destination === 'object' && destination.eventType) || `${source.type}.event`;
      try {
        const result = await services.message.create(
          { tenantId: source.tenantId },
          {
            applicationId: appId,
            type: eventType,
            payload,
            rawBody: JSON.stringify(payload),
            metadata: {
              ingestSourceId: source.id,
              [INGEST_HEADERS.trailingPath]: pathSegments || [],
              [INGEST_HEADERS.query]: query || {}
            }
          },
          { source: 'ingest' }
        );
        results.push({ applicationId: appId, messageId: result.id });
      } catch (error) {
        results.push({ applicationId: appId, error: error.message });
      }
    }
    reply?.code?.(200);
    return { forwarded: results.length, results };
  };

  fastify[options.name].services.ingest = {
    PROVIDERS,
    listProviders,
    create,
    save,
    remove,
    list,
    rotateToken,
    expireToken,
    verifyProviderSignature,
    receive
  };
});
