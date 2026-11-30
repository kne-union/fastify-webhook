'use strict';

const fp = require('fastify-plugin');
const { DELIVERY_TIMEOUT, RETRY_SCHEDULE, POLLING_HOLD_AT } = require('../constants');
const { MAX_RETRY_COUNT, nextRetryDelay, parseRetryAfter, parseDeliveryControl, isSuccessStatus, getHeader, redactSensitiveHeaders } = require('../utils/common');
const { signHeaders } = require('../utils/signature');
const { assertOutboundUrl, sendHttp } = require('../utils/outbound');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, services, Op } = ctx;

  /** 解析 kne-oidc / 自定义出站 access_token（返回字符串；未配置返回 null） */
  const resolveAccessToken = async params => {
    if (typeof options.getOutboundAccessToken === 'function') {
      return options.getOutboundAccessToken(params);
    }
    const oidc = options.oidc || fastify.oidc;
    if (oidc?.serviceClient?.getServiceToken) {
      return oidc.serviceClient.getServiceToken({
        resource: params.resource,
        scope: params.scope
      });
    }
    return null;
  };

  /** 构造出站请求（HMAC 签名 + 可选 kne-oidc Bearer + 变换后 payload） */
  const buildRequest = async (attempt, message, endpoint, transformed) => {
    const rawBody = transformed?.body != null ? transformed.body : attempt.requestBody || message.rawBody || '{}';
    const id = attempt.webhookId || message.uid || message.id?.toString();
    const timestamp = Math.floor(Date.now() / 1000);
    let headers = Object.assign({}, endpoint.headers || {}, { 'content-type': 'application/json' }, signHeaders({ id, timestamp, rawBody, secret: endpoint.secret }), transformed?.headers || {});
    headers = await utils.applyOutboundAuth({
      endpoint,
      headers,
      resolveAccessToken
    });
    return {
      method: transformed?.method || 'POST',
      url: transformed?.url || endpoint.url,
      headers,
      body: rawBody
    };
  };

  /**
   * 多实例安全抢占：仅当 status 仍为 pending/retrying 时切到 sending。
   * 返回 false 表示已被其它实例抢走。
   */
  const claimAttempt = async (tenantId, attemptId) => {
    const [affected] = await models.attempt.update(
      { status: 'sending', startAt: new Date() },
      {
        where: {
          tenantId,
          id: attemptId,
          status: { [Op.in]: ['pending', 'retrying'] }
        }
      }
    );
    return affected > 0;
  };

  const releaseClaim = async attempt => {
    // FIFO 未轮到等场景：把抢占改回可调度状态，避免卡在 sending
    attempt.status = Number(attempt.retryCount) > 0 ? 'retrying' : 'pending';
    attempt.startAt = null;
    await attempt.save();
  };

  /**
   * 执行一次投递尝试。
   * @param {string} tenantId
   * @param {number} attemptId
   * @param {object} [override] 覆盖项（如 skipTransform、alreadyClaimed）
   */
  const dispatch = async (tenantId, attemptId, override = {}) => {
    const attempt = await models.attempt.findOne({ where: { tenantId, id: attemptId } });
    if (!attempt) {
      return { skipped: true };
    }

    // 先原子抢占再投递，避免多实例在 throttle/fifo 窗口内重复出站
    if (!override.alreadyClaimed) {
      if (!(await claimAttempt(tenantId, attemptId))) {
        return { skipped: true, reason: 'claimed-by-other' };
      }
      await attempt.reload();
    } else if (attempt.status !== 'sending') {
      return { skipped: true, reason: 'not-sending' };
    }

    const message = await models.message.findOne({ where: { tenantId, id: attempt.messageId } });
    const endpoint = await models.endpoint.findOne({ where: { tenantId, id: attempt.endpointId } });
    if (!message || !endpoint) {
      attempt.status = 'failed';
      attempt.error = '消息或端点不存在';
      await attempt.save();
      return { error: attempt.error };
    }
    if (endpoint.status !== 'active') {
      attempt.status = 'failed';
      attempt.error = '端点未激活';
      await attempt.save();
      return { error: attempt.error };
    }
    // Polling 端点：attempt 即待消费队列，由 polling.consume 驱动，不做 HTTP 出站
    if (endpoint.kind === 'polling') {
      // resend 等场景可能把 nextAttemptAt 改成“现在”，重新压回挂起时间，避免每个 tick 被反复唤醒
      attempt.nextAttemptAt = POLLING_HOLD_AT;
      await releaseClaim(attempt);
      return { skipped: true, reason: 'polling-wait' };
    }

    // 平滑限流：拿不到槽位就把本次投递推迟到窗口滑出后，不能阻塞调度循环或强行发送
    if (services.throttle) {
      // 端点级限流无需回查应用，少一次查询
      const application = endpoint.throttleRate == null ? await models.application.findOne({ where: { tenantId, id: endpoint.applicationId } }) : null;
      const wait = await services.throttle.acquire(endpoint, application);
      if (wait > 0) {
        attempt.nextAttemptAt = new Date(Date.now() + wait);
        await releaseClaim(attempt);
        return { skipped: true, reason: 'throttle-wait', wait };
      }
    }

    // FIFO 端点：同一应用内严格串行，上一条成功后才发下一条
    if (endpoint.kind === 'fifo' && services.fifo) {
      const canProceed = await services.fifo.acquire(attempt);
      if (!canProceed) {
        await releaseClaim(attempt);
        return { skipped: true, reason: 'fifo-waiting' };
      }
    }

    const startAt = attempt.startAt || new Date();
    attempt.retryCount = attempt.retryCount || 0;
    await attempt.save();

    // 变换脚本
    let transformed = null;
    if (!override.skipTransform && services.transform?.enabled && endpoint.kind !== 'sink') {
      try {
        transformed = await services.transform.runForEndpoint(tenantId, endpoint.id, {
          method: 'POST',
          url: endpoint.url,
          payload: message.payload,
          rawBody: message.rawBody,
          eventType: message.type,
          transformationsParams: {},
          events: [{ payload: message.payload, eventType: message.type }]
        });
        if (transformed?.cancel) {
          attempt.status = 'success';
          attempt.canceled = true;
          attempt.endAt = new Date();
          attempt.duration = attempt.endAt - startAt;
          attempt.responseStatus = 200;
          attempt.responseBody = 'canceled by transformation';
          await attempt.save();
          await services.endpoint.resetFailure(tenantId, endpoint.id);
          await finalizeMessage(tenantId, attempt.messageId);
          return { canceled: true };
        }
      } catch (error) {
        fastify.log?.error?.({ err: error }, 'transformation failed');
      }
    }

    let response;
    let error = null;
    let request = null;
    try {
      request = await buildRequest(attempt, message, endpoint, transformed);
      // 明文 Bearer 只用于发送；落库脱敏，避免 attempt 详情泄露 access_token
      attempt.requestHeaders = redactSensitiveHeaders(request.headers);
      attempt.requestBody = request.body;
      attempt.transformedBody = request.body;
      await attempt.save();
      // 投递前（含变换改写后的 URL）再次做 SSRF 校验
      assertOutboundUrl(request.url, { allowPrivateUrl: options.allowPrivateUrl });
      response = await sendHttp(
        {
          method: request.method,
          url: request.url,
          headers: request.headers,
          body: request.body,
          timeout: DELIVERY_TIMEOUT
        },
        {
          httpClient: options.httpClient,
          allowPrivateUrl: options.allowPrivateUrl,
          skipUrlCheck: true
        }
      );
    } catch (err) {
      error = err?.message || String(err);
    }

    const endAt = new Date();
    attempt.endAt = endAt;
    attempt.duration = endAt - startAt;

    const statusCode = response ? response.status : 0;
    const responseHeaders = response ? response.headers || {} : {};
    const rawResponseBody = response ? response.body : '';
    attempt.responseStatus = statusCode || null;
    attempt.responseHeaders = responseHeaders;
    attempt.responseBody = String(rawResponseBody).slice(0, 8192);
    attempt.error = error;

    // Delivery Control 响应头
    const control = parseDeliveryControl(responseHeaders);
    if (control === 'abort-message') {
      attempt.status = 'success';
      await attempt.save();
      await finalizeMessage(tenantId, attempt.messageId);
      return { aborted: true };
    }
    if (control === 'disable') {
      await services.endpoint.setStatus({ tenantId }, { id: endpoint.id, status: 'disabled', reason: '端点通过响应头请求禁用' });
    }

    if (!error && isSuccessStatus(statusCode)) {
      attempt.status = 'success';
      attempt.nextAttemptAt = null;
      await attempt.save();
      await services.endpoint.resetFailure(tenantId, endpoint.id);
      await finalizeMessage(tenantId, attempt.messageId);
      if (services.operational?.emit) {
        await services.operational.emit({ tenantId }, 'message.delivered', {
          messageId: attempt.messageId,
          endpointId: endpoint.id,
          attemptId: attempt.id
        });
      }
      return { success: true, attemptId: attempt.id };
    }

    const retryAfter = parseRetryAfter(getHeader(responseHeaders, 'retry-after'));
    const nextDelay = retryAfter != null ? retryAfter : nextRetryDelay(attempt.retryCount);
    const willRetry = attempt.retryCount + 1 < MAX_RETRY_COUNT;

    // 非 2xx 但没抛异常时 error 会是空，排障看不到原因；补一条可读错误
    if (!attempt.error) {
      attempt.error = statusCode ? `HTTP ${statusCode}` : '投递失败';
    }

    attempt.status = willRetry ? 'retrying' : 'failed';
    attempt.retryCount = attempt.retryCount + 1;
    attempt.nextAttemptAt = willRetry ? new Date(Date.now() + nextDelay) : null;
    await attempt.save();

    if (!willRetry) {
      if (services.operational?.emit) {
        await services.operational.emit({ tenantId }, 'message.attempt.exhausted', {
          messageId: attempt.messageId,
          endpointId: endpoint.id,
          attemptId: attempt.id
        });
      }
      await finalizeMessage(tenantId, attempt.messageId);
    }

    await services.endpoint.recordFailure(tenantId, endpoint.id, await getEnvironment(tenantId, message));
    return { success: false, retrying: willRetry, attemptId: attempt.id, nextAttemptAt: attempt.nextAttemptAt };
  };

  const getEnvironment = async (tenantId, message) => {
    if (message.environmentId) {
      return models.environment.findOne({ where: { tenantId, id: message.environmentId } });
    }
    return models.environment.findOne({ where: { tenantId, region: message.region || 'default' } });
  };

  /** 消息状态汇总：所有 attempt 终态后确定消息状态 */
  const finalizeMessage = async (tenantId, messageId) => {
    const message = await models.message.findOne({ where: { tenantId, id: messageId } });
    if (!message || message.status === 'aborted') {
      return;
    }
    const counts = await models.attempt.findAll({
      where: { tenantId, messageId },
      attributes: ['status', [ctx.Sequelize.fn('COUNT', ctx.Sequelize.col('id')), 'count']],
      group: ['status'],
      raw: true
    });
    const map = {};
    counts.forEach(item => {
      map[item.status] = Number(item.count);
    });
    const active = (map.pending || 0) + (map.sending || 0) + (map.retrying || 0);
    if (active > 0) {
      message.status = 'sending';
    } else if ((map.failed || 0) > 0 && (map.success || 0) === 0) {
      message.status = 'failed';
    } else {
      message.status = 'success';
    }
    await message.save();

    const environment = await getEnvironment(tenantId, message);
    if (message.status === 'success' && environment?.settings?.retentionPolicy === 'delete-on-delivery') {
      await services.message.purgePayload(message.id);
    }
  };

  /**
   * 回收卡死的 sending：进程崩溃或长时间卡在 throttle 后，否则永远不会再被 runDue 扫到。
   * 置回 retrying，并立刻可调度（nextAttemptAt=now）。
   */
  const reclaimStaleSending = async (limit = 100) => {
    const timeoutMs = Number(options.staleSendingTimeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return { reclaimed: 0 };
    }
    const cutoff = new Date(Date.now() - timeoutMs);
    const stale = await models.attempt.findAll({
      where: {
        status: 'sending',
        startAt: { [Op.lte]: cutoff }
      },
      attributes: ['id'],
      limit,
      order: [['startAt', 'ASC']]
    });
    if (!stale.length) {
      return { reclaimed: 0 };
    }
    const now = new Date();
    const [affected] = await models.attempt.update(
      {
        status: 'retrying',
        startAt: null,
        nextAttemptAt: now
      },
      {
        where: {
          id: { [Op.in]: stale.map(item => item.id) },
          status: 'sending'
        }
      }
    );
    return { reclaimed: affected };
  };

  /** 调度器 tick：先回收过期 sending，再取出到期 attempt，先 claim 再 dispatch（多实例安全） */
  const runDue = async (limit = 100) => {
    const stale = await reclaimStaleSending(limit);
    const due = await models.attempt.findAll({
      where: {
        status: { [Op.in]: ['pending', 'retrying'] },
        nextAttemptAt: { [Op.lte]: new Date() }
      },
      order: [['nextAttemptAt', 'ASC']],
      limit
    });
    const results = [];
    for (const attempt of due) {
      if (!(await claimAttempt(attempt.tenantId, attempt.id))) {
        results.push({ skipped: true, reason: 'claimed-by-other' });
        continue;
      }
      results.push(await dispatch(attempt.tenantId, attempt.id, { alreadyClaimed: true }));
    }
    return { processed: results.length, results, reclaimed: stale.reclaimed };
  };

  fastify[options.name].services.delivery = {
    dispatch,
    runDue,
    buildRequest,
    finalizeMessage,
    claimAttempt,
    reclaimStaleSending,
    RETRY_SCHEDULE
  };
});
