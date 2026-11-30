'use strict';

const crypto = require('node:crypto');
const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

const auth = { tenantId: 'tenant_test' };

const githubSignature = (rawBody, secret) => {
  const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
};

describe('覆盖率补齐：Sink / Polling / Ingest / MCP / Retention', () => {
  let fastify;
  let calls;

  beforeEach(async () => {
    calls = [];
    fastify = await buildApp({
      allowPrivateUrl: true,
      payloadRetentionDays: 30,
      httpClient: {
        request: async ({ method, url, headers, body }) => {
          calls.push({ method, url, headers, body });
          return { status: 200, headers: {}, body: '{}' };
        }
      }
    });
  });

  afterEach(async () => {
    await fastify.close();
  });

  describe('sink.deliver', () => {
    it('未知类型失败；HTTP sink 成功并更新 lastProcessedAt', async () => {
      const stream = await fastify.webhook.services.stream.createStream(auth, { name: 's1' });
      const unknown = await fastify.webhook.services.stream.createSink(auth, String(stream.id), {
        type: 'datadog',
        config: { url: 'https://collector.example.com/in' }
      });
      unknown.type = 'not-a-sink';
      const bad = await fastify.webhook.services.sink.deliver(unknown, [{ eventType: 'a', payload: {} }]);
      expect(bad.success).to.equal(false);
      expect(bad.error).to.match(/不支持的 Sink/);

      const sink = await fastify.webhook.models.sink.findByPk(unknown.id);
      sink.type = 'datadog';
      sink.config = { url: 'https://collector.example.com/in', format: 'json' };
      await sink.save();
      const ok = await fastify.webhook.services.sink.deliver(sink, [{ eventType: 'order.created', payload: { id: 1 } }]);
      expect(ok.success).to.equal(true);
      expect(calls.some(item => item.url.includes('collector.example.com'))).to.equal(true);
      await sink.reload();
      expect(sink.lastProcessedAt).to.be.ok;
    });

    it('transformation cancel / 失败 / 改写事件', async () => {
      const stream = await fastify.webhook.services.stream.createStream(auth, { name: 's2' });
      const sink = await fastify.webhook.services.stream.createSink(auth, String(stream.id), {
        type: 'datadog',
        config: { url: 'https://collector.example.com/in2' },
        transformation: { code: 'function handler(input) { return { cancel: true }; }' }
      });
      const canceled = await fastify.webhook.services.sink.deliver(sink, [{ eventType: 'x', payload: {} }]);
      expect(canceled).to.deep.include({ success: true, canceled: true });

      sink.transformation = { code: 'function handler() { throw new Error("boom"); }' };
      await sink.save();
      const failed = await fastify.webhook.services.sink.deliver(sink, [{ eventType: 'x', payload: {} }]);
      expect(failed.success).to.equal(false);
      expect(failed.error).to.match(/Sink transformation/);

      sink.transformation = {
        code: 'function handler(input) { return { data: [{ eventType: "rewritten", payload: { ok: true } }] }; }'
      };
      await sink.save();
      const rewritten = await fastify.webhook.services.sink.deliver(sink, [{ eventType: 'x', payload: {} }]);
      expect(rewritten.success).to.equal(true);
      const last = calls[calls.length - 1];
      expect(last.body).to.include('rewritten');
    });
  });

  describe('stream', () => {
    it('CRUD + publish 按 sink 过滤投递并标记 consumed', async () => {
      const stream = await fastify.webhook.services.stream.createStream(auth, {
        name: 'publish',
        uid: 'stream_pub',
        description: 'd1'
      });
      await fastify.webhook.services.stream.saveStream(auth, {
        id: stream.id,
        name: 'publish-2',
        description: 'd2',
        status: 'active'
      });
      const listed = await fastify.webhook.services.stream.listStreams(auth, { page: 1, pageSize: 10 });
      expect(listed.totalCount).to.be.greaterThan(0);
      expect(listed.pageData.some(item => String(item.id) === String(stream.id))).to.equal(true);

      const sink = await fastify.webhook.services.stream.createSink(auth, String(stream.id), {
        type: 'datadog',
        uid: 'sink_pub',
        config: { url: 'https://collector.example.com/stream' },
        eventTypes: ['order.created']
      });
      await fastify.webhook.services.stream.saveSink(auth, {
        id: sink.id,
        batchSize: 50,
        status: 'active',
        eventTypes: ['order.created']
      });
      const sinks = await fastify.webhook.services.stream.listSinks(auth, { streamId: String(stream.id) });
      expect(sinks.some(item => String(item.id) === String(sink.id))).to.equal(true);

      const result = await fastify.webhook.services.stream.publishEvents(auth, String(stream.id), [
        { eventType: 'order.created', payload: { id: 1 } },
        { eventType: 'order.paid', payload: { id: 2 } }
      ]);
      expect(result.published).to.equal(2);
      expect(result.sinks).to.have.length(1);
      expect(result.sinks[0].success).to.equal(true);
      const events = await fastify.webhook.models.streamEvent.findAll({ where: { streamId: stream.id } });
      expect(events.every(item => item.consumed)).to.equal(true);

      await fastify.webhook.services.stream.removeSink(auth, { id: sink.id });
      await fastify.webhook.services.stream.removeStream(auth, { id: stream.id });
      expect(await fastify.webhook.models.stream.count({ where: { id: stream.id } })).to.equal(0);
    });

    it('空 events 抛错；不支持类型拒绝创建；缺失资源抛错', async () => {
      const stream = await fastify.webhook.services.stream.createStream(auth, { name: 'empty' });
      try {
        await fastify.webhook.services.stream.publishEvents(auth, String(stream.id), []);
        expect.fail('应抛错');
      } catch (error) {
        expect(error.message).to.match(/events 不能为空/);
      }
      try {
        await fastify.webhook.services.stream.createSink(auth, String(stream.id), { type: 'kafka' });
        expect.fail('应抛错');
      } catch (error) {
        expect(error.message).to.match(/不支持的 Sink/);
      }
      try {
        await fastify.webhook.services.stream.saveStream(auth, { id: '0' });
        expect.fail('应抛错');
      } catch (error) {
        expect(error.message).to.match(/Stream 不存在/);
      }
      try {
        await fastify.webhook.services.stream.saveSink(auth, { id: '0' });
        expect.fail('应抛错');
      } catch (error) {
        expect(error.message).to.match(/Sink 不存在/);
      }
      const first = await fastify.webhook.services.stream.createStream(auth, { name: 'dup', uid: 'stream_pub_dup' });
      const again = await fastify.webhook.services.stream.createStream(auth, { name: 'dup2', uid: 'stream_pub_dup' });
      expect(String(again.id)).to.equal(String(first.id));
    });
  });

  describe('Polling', () => {
    let endpoint;
    let credentials;

    beforeEach(async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'poll app', uid: 'poll_app' });
      endpoint = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll ep',
        kind: 'polling',
        uid: 'poll_ep'
      });
      credentials = await fastify.webhook.services.polling.createCredentials(auth, endpoint.id);
      const token = credentials.url.split('/').pop();
      credentials.token = token;

      await fastify.webhook.models.attempt.bulkCreate([
        {
          tenantId: 'tenant_test',
          endpointId: endpoint.id,
          messageId: 9001,
          webhookId: 'wh_poll_1',
          status: 'pending',
          requestBody: '{"a":1}',
          requestHeaders: { 'content-type': 'application/json' },
          retryCount: 0
        },
        {
          tenantId: 'tenant_test',
          endpointId: endpoint.id,
          messageId: 9001,
          webhookId: 'wh_poll_2',
          status: 'pending',
          requestBody: '{"a":2}',
          requestHeaders: {},
          retryCount: 0
        }
      ]);
    });

    it('凭证无效 / 缺少 consumerId 被拒绝', async () => {
      try {
        await fastify.webhook.services.polling.consume({
          token: credentials.token,
          apiKey: 'bad',
          consumerId: 'c1'
        });
        expect.fail('应抛错');
      } catch (error) {
        expect(error.statusCode).to.equal(401);
      }
      try {
        await fastify.webhook.services.polling.consume({
          token: credentials.token,
          apiKey: credentials.apiKey,
          consumerId: ''
        });
        expect.fail('应抛错');
      } catch (error) {
        expect(error.statusCode).to.equal(400);
      }
    });

    it('consume 返回批次；租约内重复拉取；commit 推进 offset 并标记成功', async () => {
      const first = await fastify.webhook.services.polling.consume({
        token: credentials.token,
        apiKey: credentials.apiKey,
        consumerId: 'worker-a',
        batchSize: 10
      });
      expect(first.messages).to.have.length(2);
      expect(first.messages[0].body).to.equal('{"a":1}');
      expect(first.messages[0].offset).to.not.equal(first.messages[1].offset);
      expect(first.nextOffset).to.equal(first.messages[1].offset);

      const leased = await fastify.webhook.services.polling.consume({
        token: credentials.token,
        apiKey: credentials.apiKey,
        consumerId: 'worker-a',
        batchSize: 10
      });
      // 租约未过期时从 leaseOffset 继续，本批已拉完则为空
      expect(leased.messages).to.have.length(0);

      const committed = await fastify.webhook.services.polling.commit({
        token: credentials.token,
        apiKey: credentials.apiKey,
        consumerId: 'worker-a',
        offset: first.nextOffset
      });
      expect(String(committed.offset)).to.equal(String(first.nextOffset));
      const attempts = await fastify.webhook.models.attempt.findAll({ where: { endpointId: endpoint.id } });
      expect(attempts.every(item => item.status === 'success')).to.equal(true);
    });

    it('真实建消息就会为 polling 端点生成待消费记录，调度器不投递，commit 后消息成功', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'poll e2e', uid: 'poll_e2e' });
      const ep = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll e2e ep',
        kind: 'polling',
        url: 'https://example.com/poll'
      });
      const message = await fastify.webhook.services.message.create(auth, {
        applicationId: String(app.id),
        type: 'poll.e2e',
        payload: { n: 1 }
      });

      const created = await fastify.webhook.models.attempt.findAll({ where: { endpointId: ep.id } });
      expect(created).to.have.length(1);
      expect(created[0].status).to.equal('pending');

      // 调度器不能把 polling 的待消费记录当成到期投递拉走
      const run = await fastify.webhook.services.delivery.runDue(200);
      expect(run.results.some(item => item.reason === 'polling-wait')).to.equal(false);
      expect(run.results.some(item => String(item.attemptId) === String(created[0].id))).to.equal(false);
      expect((await fastify.webhook.models.attempt.findByPk(created[0].id)).status).to.equal('pending');

      // 消费者能拉到，commit 后 attempt 与消息都收敛为成功
      const cred = await fastify.webhook.services.polling.createCredentials(auth, ep.id);
      const token = cred.url.split('/').pop();
      const consumed = await fastify.webhook.services.polling.consume({ token, apiKey: cred.apiKey, consumerId: 'e2e-consumer' });
      expect(consumed.messages).to.have.length(1);
      await fastify.webhook.services.polling.commit({ token, apiKey: cred.apiKey, consumerId: 'e2e-consumer', offset: consumed.nextOffset });

      expect((await fastify.webhook.models.attempt.findByPk(created[0].id)).status).to.equal('success');
      expect((await fastify.webhook.models.message.findByPk(message.id)).status).to.equal('success');
    });

    it('一批 commit 跨多条消息时逐条收敛，不会只更新首条', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'poll batch', uid: 'poll_batch' });
      const ep = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll batch ep',
        kind: 'polling',
        url: 'https://example.com/poll'
      });
      const messages = [];
      for (let i = 0; i < 3; i += 1) {
        messages.push(await fastify.webhook.services.message.create(auth, { applicationId: String(app.id), type: 'poll.batch', payload: { i } }));
      }

      const cred = await fastify.webhook.services.polling.createCredentials(auth, ep.id);
      const token = cred.url.split('/').pop();
      const consumed = await fastify.webhook.services.polling.consume({ token, apiKey: cred.apiKey, consumerId: 'batch-consumer' });
      expect(consumed.messages).to.have.length(3);
      await fastify.webhook.services.polling.commit({
        token,
        apiKey: cred.apiKey,
        consumerId: 'batch-consumer',
        offset: consumed.nextOffset
      });

      for (const message of messages) {
        expect((await fastify.webhook.models.message.findByPk(message.id)).status).to.equal('success');
      }
    });

    it('polling 凭证只能签发给本租户的 polling 端点', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'poll guard', uid: 'poll_guard' });
      const pollingEp = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll guard ep',
        kind: 'polling',
        url: 'https://example.com/poll'
      });
      const httpEp = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll guard http',
        url: 'https://example.com/http'
      });

      let crossError;
      try {
        await fastify.webhook.services.polling.createCredentials({ tenantId: 'other_tenant' }, pollingEp.id);
      } catch (error) {
        crossError = error;
      }
      expect(crossError).to.exist;

      let kindError;
      try {
        await fastify.webhook.services.polling.createCredentials(auth, httpEp.id);
      } catch (error) {
        kindError = error;
      }
      expect(kindError).to.exist;

      const ok = await fastify.webhook.services.polling.createCredentials(auth, pollingEp.id);
      expect(ok.apiKey).to.be.a('string');
    });

    it('对 polling 记录 resend 会重新入队（已提交的记录能被再次消费）', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'poll resend', uid: 'poll_resend' });
      const ep = await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'poll resend ep',
        kind: 'polling',
        url: 'https://example.com/poll'
      });
      const message = await fastify.webhook.services.message.create(auth, {
        applicationId: String(app.id),
        type: 'poll.resend',
        payload: { n: 1 }
      });

      const cred = await fastify.webhook.services.polling.createCredentials(auth, ep.id);
      const token = cred.url.split('/').pop();
      const first = await fastify.webhook.services.polling.consume({ token, apiKey: cred.apiKey, consumerId: 'resend-consumer' });
      expect(first.messages).to.have.length(1);
      await fastify.webhook.services.polling.commit({
        token,
        apiKey: cred.apiKey,
        consumerId: 'resend-consumer',
        offset: first.nextOffset
      });
      expect((await fastify.webhook.models.message.findByPk(message.id)).status).to.equal('success');

      const originalId = first.messages[0].attemptId;
      const resent = await fastify.webhook.services.attempt.resend(auth, { id: originalId });
      // 已提交的记录 id 小于 consumer offset，必须生成新记录才拉得到
      expect(String(resent.id)).to.not.equal(String(originalId));

      const again = await fastify.webhook.services.polling.consume({ token, apiKey: cred.apiKey, consumerId: 'resend-consumer' });
      expect(again.messages).to.have.length(1);
      expect(again.messages[0].webhookId).to.equal(first.messages[0].webhookId);

      // 依旧不参与出站投递
      const run = await fastify.webhook.services.delivery.runDue(200);
      expect(run.results.some(item => item.reason === 'polling-wait')).to.equal(false);
    });
  });

  describe('Ingest', () => {
    it('github 签名通过后转发到 destination；错误签名拒绝', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'ingest app', uid: 'ingest_app' });
      await fastify.webhook.services.endpoint.create(auth, {
        applicationId: String(app.id),
        name: 'out',
        url: 'https://example.com/hook',
        eventTypes: ['github.event']
      });
      const source = await fastify.webhook.services.ingest.create(auth, {
        name: 'gh',
        type: 'github',
        config: { secret: 'gh_secret' },
        destinations: [{ applicationId: String(app.id), eventType: 'github.event' }]
      });

      const rawBody = JSON.stringify({ zen: 'ok' });
      const bad = await fastify.webhook.services.ingest
        .receive({ headers: { 'x-hub-signature-256': 'sha256=dead' }, rawBody, method: 'POST', url: '/ingest' }, { code: () => {} }, { sourceId: String(source.id), token: source.token })
        .then(() => null)
        .catch(error => error);
      expect(bad.statusCode).to.equal(401);

      const ok = await fastify.webhook.services.ingest.receive(
        {
          headers: { 'x-hub-signature-256': githubSignature(rawBody, 'gh_secret') },
          rawBody,
          method: 'POST',
          url: '/ingest'
        },
        { code: () => {} },
        { sourceId: String(source.id), token: source.token, pathSegments: ['extra'], query: { a: '1' } }
      );
      expect(ok.forwarded).to.equal(1);
      expect(ok.results[0].messageId).to.exist;

      const listed = await fastify.webhook.services.ingest.list(auth, { type: 'github' });
      expect(listed.totalCount).to.be.greaterThan(0);
      const byName = await fastify.webhook.services.ingest.list(auth, { name: source.name.slice(0, 4) });
      expect(byName.pageData.some(item => String(item.id) === String(source.id))).to.equal(true);
      const miss = await fastify.webhook.services.ingest.list(auth, { name: '__no_such_ingest__' });
      expect(miss.totalCount).to.equal(0);
      await fastify.webhook.services.ingest.save(auth, { id: source.id, status: 'disabled' });
      const expired = await fastify.webhook.services.ingest.expireToken(auth, { sourceId: String(source.id) });
      expect(expired.expired).to.be.greaterThan(0);
    });

    it('verifyProviderSignature 覆盖 stripe / slack / shopify', () => {
      const rawBody = '{"ok":true}';
      const secret = 'sec';
      const stripeTs = '1700000000';
      const stripeSig = crypto.createHmac('sha256', secret).update(`${stripeTs}.${rawBody}`).digest('hex');
      expect(fastify.webhook.services.ingest.verifyProviderSignature('stripe', { secret }, { 'stripe-signature': `t=${stripeTs},v1=${stripeSig}` }, rawBody)).to.equal(true);

      const slackTs = '1700000001';
      const slackSig = crypto.createHmac('sha256', secret).update(`v0:${slackTs}:${rawBody}`).digest('hex');
      expect(fastify.webhook.services.ingest.verifyProviderSignature('slack', { secret }, { 'x-slack-signature': `v0=${slackSig}`, 'x-slack-request-timestamp': slackTs }, rawBody)).to.equal(true);

      const shopifySig = crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
      expect(fastify.webhook.services.ingest.verifyProviderSignature('shopify', { secret }, { 'x-shopify-hmac-sha256': shopifySig }, rawBody)).to.equal(true);
    });
  });

  describe('MCP', () => {
    it('emitEvents 向运营订阅推送；getSkills 基于事件目录', async () => {
      await fastify.webhook.services.eventType.create(auth, {
        name: 'agent.ping',
        displayName: 'Agent Ping',
        description: 'ping skill',
        schema: { type: 'object' }
      });
      await fastify.webhook.services.operational.subscribe(auth, {
        url: 'https://agent.example.com/hooks',
        eventTypes: ['*'],
        secret: 'whsec_' + Buffer.from('mcp-secret-012345678901234').toString('base64')
      });

      const sent = await fastify.webhook.services.mcp.emitEvents(auth, [{ eventType: 'agent.ping', payload: { hello: true } }]);
      expect(sent.sent).to.equal(1);
      expect(sent.results[0].status).to.equal(200);
      expect(calls.some(item => item.url.includes('agent.example.com'))).to.equal(true);

      const skills = await fastify.webhook.services.mcp.getSkills(auth);
      expect(skills.skills.some(item => item.name === 'agent.ping')).to.equal(true);
    });
  });

  describe('Retention', () => {
    it('清理超出默认/自定义保留期的 payload 与过期会话', async () => {
      const app = await fastify.webhook.services.application.create(auth, { name: 'ret app', uid: 'ret_app' });
      const oldDefault = await fastify.webhook.models.message.create({
        tenantId: 'tenant_test',
        applicationId: app.id,
        type: 'old.default',
        payload: { keep: false },
        rawBody: '{}',
        status: 'success',
        createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
      });
      const oldCustom = await fastify.webhook.models.message.create({
        tenantId: 'tenant_test',
        applicationId: app.id,
        type: 'old.custom',
        payload: { keep: false },
        rawBody: '{}',
        payloadRetentionPeriod: 1,
        status: 'success',
        createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
      });
      const fresh = await fastify.webhook.models.message.create({
        tenantId: 'tenant_test',
        applicationId: app.id,
        type: 'fresh',
        payload: { keep: true },
        rawBody: '{}',
        status: 'success',
        createdAt: new Date()
      });
      await fastify.webhook.models.idempotency.create({
        tenantId: 'tenant_test',
        key: 'expired-key',
        endpoint: 'message.create',
        fingerprint: 'fp',
        response: {},
        expiresAt: new Date(Date.now() - 1000)
      });
      await fastify.webhook.models.appPortalSession.create({
        tenantId: 'tenant_test',
        applicationId: app.id,
        tokenHash: 'hash',
        expiresAt: new Date(Date.now() - 1000),
        featureFlags: [],
        status: 'active'
      });

      const result = await fastify.webhook.services.retention.cleanup();
      expect(result.purged).to.be.greaterThan(0);
      await oldDefault.reload();
      await oldCustom.reload();
      await fresh.reload();
      expect(oldDefault.payload).to.equal(null);
      expect(oldCustom.payload).to.equal(null);
      expect(fresh.payload).to.deep.equal({ keep: true });
      expect(await fastify.webhook.models.idempotency.count()).to.equal(0);
      expect(await fastify.webhook.models.appPortalSession.count()).to.equal(0);
    });
  });
});
