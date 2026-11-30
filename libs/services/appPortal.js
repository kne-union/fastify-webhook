'use strict';

const fp = require('fastify-plugin');
const { generateToken } = require('../utils/common');
const { hashToken } = require('../utils/common');

const MAGIC_LINK_TTL = 7 * 24 * 60 * 60 * 1000; // 7 天

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, tenantWhere, Op } = ctx;

  const portalBaseUrl = options.portalBaseUrl || '/api/webhook/portal';

  /** 生成 magic link，返回一次性 token 与 URL */
  const appPortalAccess = async (authenticatePayload, { applicationId, featureFlags, sessionId, next, branding } = {}) => {
    if (!applicationId) {
      throw new Error('缺少应用 ID');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const token = generateToken();
    const record = await models.appPortalSession.create({
      applicationId,
      tenantId,
      tokenHash: hashToken(token),
      sessionId: sessionId || null,
      featureFlags: featureFlags || [],
      next: next || null,
      branding: branding || {},
      expiresAt: new Date(Date.now() + MAGIC_LINK_TTL),
      status: 'active'
    });
    const query = new URLSearchParams({ token });
    if (branding) {
      Object.entries(branding).forEach(([key, value]) => {
        if (value != null) {
          query.set(key, String(value));
        }
      });
    }
    return {
      token,
      url: `${portalBaseUrl}?${query.toString()}`,
      expiresAt: record.expiresAt
    };
  };

  /** 校验 magic link token 并返回会话上下文 */
  const verifySession = async (token) => {
    const record = await models.appPortalSession.findOne({
      where: { tokenHash: hashToken(token), status: 'active', expiresAt: { [Op.gt]: new Date() } }
    });
    if (!record) {
      throw new Error('Portal 会话无效或已过期');
    }
    if (!record.usedAt) {
      record.usedAt = new Date();
      await record.save();
    }
    return {
      applicationId: record.applicationId,
      tenantId: record.tenantId,
      featureFlags: record.featureFlags || [],
      sessionId: record.sessionId,
      next: record.next,
      branding: record.branding || {}
    };
  };

  /** 按 sessionId 失效全部会话（Expire All） */
  const expireAll = async (authenticatePayload, { sessionId, applicationId } = {}) => {
    if (!sessionId && !applicationId) {
      throw new Error('必须提供 sessionId 或 applicationId');
    }
    const where = tenantWhere(authenticatePayload, { status: 'active' });
    if (sessionId) {
      where.sessionId = sessionId;
    }
    if (applicationId) {
      where.applicationId = applicationId;
    }
    const [updated] = await models.appPortalSession.update({ status: 'expired' }, { where });
    return { expired: updated };
  };

  fastify[options.name].services.appPortal = { appPortalAccess, verifySession, expireAll };
});
