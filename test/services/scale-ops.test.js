'use strict';

const { expect } = require('chai');
const { buildApp } = require('../helpers/app');

describe('规模化：统计 / 异步任务降级 / 子资源写入', () => {
  let fastify;

  afterEach(async () => {
    if (fastify) {
      await fastify.close();
      fastify = null;
    }
  });

  it('merge-lock 对 sqlite/postgres 分支可解析', () => {
    const { supportsRowLock } = require('../../libs/utils/merge-lock');
    expect(supportsRowLock('postgres')).to.equal(true);
    expect(supportsRowLock('sqlite')).to.equal(false);
  });

  it('overview 汇总消息/投递/事件当前状态', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    expect(fastify.webhookStatistics).to.equal(undefined);
    expect(fastify.webhook.services.statsEmit).to.equal(undefined);
    expect(fastify.webhook.services.stats.overview).to.be.a('function');

    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'stats-app' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep',
      url: 'https://example.com/hook'
    });
    for (let i = 0; i < 3; i++) {
      await fastify.webhook.services.message.create(auth, {
        applicationId: app.id,
        type: 'user.created',
        payload: { id: i + 1 }
      });
    }

    const overview = await fastify.webhook.services.stats.overview(auth, {});
    expect(overview.endpoints.total).to.equal(1);
    expect(overview.applications.total).to.equal(1);
    expect(overview.messages.total).to.equal(3);
    expect(overview.messages.byStatus.pending).to.equal(3);
    expect(overview.attempts.byStatus.pending).to.equal(3);
    expect(overview.events.top.some(item => item.key === 'user.created' && item.value === 3)).to.equal(true);
  });

  it('无匹配端点的消息记为 aborted，不记 success', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'no-ep-app' });
    const result = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { id: 1 }
    });
    expect(result.endpoints).to.equal(0);
    expect(result.status).to.equal('aborted');

    const overview = await fastify.webhook.services.stats.overview(auth, {});
    expect(overview.messages.total).to.equal(1);
    expect(overview.messages.byStatus).to.deep.equal({ aborted: 1 });
    expect(overview.attempts.total).to.equal(0);
  });

  it('无宿主 task 时 recover 同步执行；超额报错', async () => {
    fastify = await buildApp();
    expect(fastify.task).to.equal(undefined);
    const auth = { tenantId: 'tenant_test' };
    const result = await fastify.webhook.services.attempt.recoverFailed(auth, {});
    expect(result.async).to.equal(false);
    expect(result).to.have.property('recovered');

    const original = fastify.webhook.services.attempt.recoverFailedSync;
    fastify.webhook.services.attempt.recoverFailedSync = async () => ({ recovered: 0 });
    // 直接测 bridge 限额
    let threw = false;
    try {
      await fastify.webhook.services.taskBridge.runOrEnqueue({
        type: 'webhook.recover-failed',
        authenticatePayload: auth,
        input: {},
        estimateCount: 501,
        syncRunner: async () => ({ ok: true })
      });
    } catch (error) {
      threw = true;
      expect(error.message).to.match(/同步执行上限/);
    }
    expect(threw).to.equal(true);
    fastify.webhook.services.attempt.recoverFailedSync = original;
  });

  it('宿主 task 无 append 时回落同步（不假装异步）', async () => {
    fastify = await buildApp();
    const auth = { tenantId: 'tenant_test' };
    let syncCalled = false;
    // 模拟 1.x：有 create 无 append
    fastify.task = {
      services: {
        create: async () => {
          throw new Error('should not create without append');
        }
      }
    };
    const result = await fastify.webhook.services.taskBridge.runOrEnqueue({
      type: 'webhook.recover-failed',
      authenticatePayload: auth,
      input: {},
      estimateCount: 1,
      syncRunner: async () => {
        syncCalled = true;
        return { recovered: 1 };
      }
    });
    expect(syncCalled).to.equal(true);
    expect(result.async).to.equal(false);
    expect(result.recovered).to.equal(1);
  });

  it('overview 按 applicationId 过滤消息与投递，不串应用', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const a1 = await fastify.webhook.services.application.create(auth, { name: 'a1' });
    const a2 = await fastify.webhook.services.application.create(auth, { name: 'a2' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: a1.id,
      name: 'ep-a1-1',
      url: 'https://example.com/a1-1'
    });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: a1.id,
      name: 'ep-a1-2',
      url: 'https://example.com/a1-2'
    });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: a2.id,
      name: 'ep-a2',
      url: 'https://example.com/a2'
    });
    await fastify.webhook.services.message.create(auth, {
      applicationId: a1.id,
      type: 'user.created',
      payload: { id: 1 }
    });
    await fastify.webhook.services.message.create(auth, {
      applicationId: a1.id,
      type: 'user.created',
      payload: { id: 2 }
    });
    await fastify.webhook.services.message.create(auth, {
      applicationId: a2.id,
      type: 'user.created',
      payload: { id: 3 }
    });

    const overview = await fastify.webhook.services.stats.overview(auth, { applicationId: a1.id });
    expect(overview.messages.total).to.equal(2);
    expect(overview.attempts.total).to.equal(4);
    expect(overview.applications.total).to.equal(1);
  });

  it('overview 统计的是当前状态分布，不按状态变更次数累加', async () => {
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}/hook`;
    try {
      fastify = await buildApp({ allowPrivateUrl: true });
      const auth = { tenantId: 'tenant_test' };
      const app = await fastify.webhook.services.application.create(auth, { name: 'delivered-app' });
      for (const name of ['ep1', 'ep2']) {
        await fastify.webhook.services.endpoint.create(auth, {
          applicationId: app.id,
          name,
          url: baseUrl,
          eventTypes: ['user.created']
        });
      }
      await fastify.webhook.services.message.create(auth, {
        applicationId: app.id,
        type: 'user.created',
        payload: { a: 1 }
      });
      await fastify.webhook.services.delivery.runDue(10);
      await new Promise(resolve => setTimeout(resolve, 200));
      await fastify.webhook.services.delivery.runDue(10);

      const overview = await fastify.webhook.services.stats.overview(auth, {});
      // 1 条消息 → 2 个端点各 1 次投递
      expect(overview.messages.total).to.equal(1);
      expect(overview.messages.byStatus).to.deep.equal({ success: 1 });
      expect(overview.attempts.total).to.equal(2);
      expect(overview.attempts.byStatus).to.deep.equal({ success: 2 });
      expect(overview.attempts.successRatio).to.equal(1);
    } finally {
      if (fastify) {
        await fastify.close();
        fastify = null;
      }
      server.close();
    }
  });

  it('aborted 消息补上端点后可被 replayMissing 补投', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'replay-app' });
    const message = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { a: 1 }
    });
    expect(message.status).to.equal('aborted');

    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep',
      url: 'https://example.com/hook',
      eventTypes: ['user.created']
    });

    const result = await fastify.webhook.services.attempt.replayMissing(auth, {});
    expect(result.replayed).to.equal(1);
    const detail = await fastify.webhook.services.message.detail(auth, { id: message.id });
    // 复位的意义：finalizeMessage 会跳过 aborted，不复位则投递完仍是 aborted
    expect(detail.status).to.equal('pending');
    expect(await fastify.webhook.models.attempt.count({ where: { messageId: message.id } })).to.equal(1);
  });

  it('endpoint headers merge 不互相覆盖', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'hdr-app' });
    const endpoint = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep',
      url: 'https://example.com/hook',
      headers: { A: '1' }
    });

    await Promise.all([fastify.webhook.services.endpoint.saveHeaders(auth, { id: endpoint.id, headers: { B: '2' } }), fastify.webhook.services.endpoint.saveHeaders(auth, { id: endpoint.id, headers: { C: '3' } })]);

    const detail = await fastify.webhook.services.endpoint.detail(auth, { id: endpoint.id });
    expect(detail.headers.A).to.equal('1');
    expect(detail.headers.B).to.equal('2');
    expect(detail.headers.C).to.equal('3');
  });

  it('sink headers / transformation 窄写接口，并校验 streamId 归属', async () => {
    fastify = await buildApp();
    const auth = { tenantId: 'tenant_test' };
    const stream = await fastify.webhook.services.stream.createStream(auth, { name: 's1' });
    const other = await fastify.webhook.services.stream.createStream(auth, { name: 's2' });
    const sink = await fastify.webhook.services.stream.createSink(auth, stream.id, {
      type: 'amazonS3',
      config: { headers: { X: '1' } }
    });

    await fastify.webhook.services.stream.saveSinkHeaders(auth, {
      id: sink.id,
      streamId: stream.id,
      headers: { Y: '2' }
    });
    await fastify.webhook.services.stream.saveSinkTransformation(auth, {
      id: sink.id,
      streamId: stream.id,
      transformation: { code: 'return webhook;' }
    });

    const list = await fastify.webhook.services.stream.listSinks(auth, { streamId: stream.id });
    const saved = list.find(item => String(item.id) === String(sink.id));
    expect(saved.config.headers.X).to.equal('1');
    expect(saved.config.headers.Y).to.equal('2');
    expect(saved.transformation.code).to.equal('return webhook;');

    let crossDenied = false;
    try {
      await fastify.webhook.services.stream.saveSinkHeaders(auth, {
        id: sink.id,
        streamId: other.id,
        headers: { Z: '9' }
      });
    } catch (error) {
      crossDenied = true;
      expect(error.message).to.match(/Sink 不存在/);
    }
    expect(crossDenied).to.equal(true);

    // sink/save 同样要按路径上的 streamId 定位，否则可跨 stream 覆盖
    let saveCrossDenied = false;
    try {
      await fastify.webhook.services.stream.saveSink(auth, {
        id: sink.id,
        streamId: other.id,
        config: { hijacked: true }
      });
    } catch (error) {
      saveCrossDenied = true;
      expect(error.message).to.match(/Sink 不存在/);
    }
    expect(saveCrossDenied).to.equal(true);

    const sameStream = await fastify.webhook.services.stream.saveSink(auth, {
      id: sink.id,
      streamId: stream.id,
      config: { headers: { X: '1' } }
    });
    expect(String(sameStream.id)).to.equal(String(sink.id));

    // 空对象 + replace 必须真正清空 headers（前端删掉整个 headers 字段时走这条）
    const cleared = await fastify.webhook.services.stream.saveSinkHeaders(auth, {
      id: sink.id,
      streamId: stream.id,
      headers: {},
      mode: 'replace'
    });
    expect(cleared.config.headers).to.deep.equal({});

    // 跨 stream 删除不得生效
    await fastify.webhook.services.stream.removeSink(auth, { id: sink.id, streamId: other.id });
    const remained = await fastify.webhook.services.stream.listSinks(auth, { streamId: stream.id });
    expect(remained.some(item => String(item.id) === String(sink.id))).to.equal(true);

    await fastify.webhook.services.stream.removeSink(auth, { id: sink.id, streamId: stream.id });
    const afterRemove = await fastify.webhook.services.stream.listSinks(auth, { streamId: stream.id });
    expect(afterRemove.some(item => String(item.id) === String(sink.id))).to.equal(false);
  });

  it('message expunge 单条 / 批量 / 按应用清除 payload', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'expunge-app' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: String(app.id),
      name: 'expunge-ep',
      url: 'https://example.com/expunge',
      eventTypes: ['user.created']
    });
    const m1 = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { secret: 'a' }
    });
    const m2 = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { secret: 'b' }
    });
    const m3 = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { secret: 'c' }
    });

    const one = await fastify.webhook.services.message.expunge(auth, { id: m1.id });
    expect(one).to.deep.include({ id: m1.id, expunged: true });
    expect((await fastify.webhook.services.message.detail(auth, { id: m1.id })).payload).to.equal(null);
    // 投递记录里的请求快照同样要清掉，否则合规清除后明文仍留在 attempt 表
    const attempt = await fastify.webhook.models.attempt.findOne({ where: { messageId: m1.id } });
    expect(attempt).to.exist;
    expect(attempt.requestBody).to.equal(null);

    const batch = await fastify.webhook.services.message.expungeBatch(auth, { ids: [m2.id, m3.id] });
    expect(batch.expunged).to.equal(2);
    expect((await fastify.webhook.services.message.detail(auth, { id: m2.id })).payload).to.equal(null);

    const m4 = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { secret: 'd' }
    });
    const byApp = await fastify.webhook.services.message.expungeByApplication(auth, { applicationId: app.id });
    expect(byApp.expunged).to.be.at.least(1);
    expect((await fastify.webhook.services.message.detail(auth, { id: m4.id })).payload).to.equal(null);
  });

  it('operational 订阅 CRUD / 轮换密钥 / headers merge', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const created = await fastify.webhook.services.operational.subscribe(auth, {
      url: 'https://ops.example.com/hooks',
      eventTypes: ['endpoint.disabled'],
      headers: { 'X-A': '1' }
    });
    // 订阅响应必须给出明文密钥（唯一一次），否则调用方无法验签
    expect(created.secret).to.match(/^whsec_/);
    expect(created.secret).to.not.contain('***');

    const detail = await fastify.webhook.services.operational.detail(auth, { id: created.id });
    expect(detail.url).to.equal('https://ops.example.com/hooks');
    expect(detail.secret).to.match(/\*\*\*$/);

    const saved = await fastify.webhook.services.operational.save(auth, {
      id: created.id,
      status: 'disabled',
      eventTypes: ['endpoint.disabled', 'message.attempt.exhausted']
    });
    expect(saved.status).to.equal('disabled');
    expect(saved.eventTypes).to.have.length(2);

    await fastify.webhook.services.operational.saveHeaders(auth, {
      id: created.id,
      headers: { 'X-B': '2' }
    });
    const withHeaders = await fastify.webhook.services.operational.detail(auth, { id: created.id });
    expect(withHeaders.headers).to.deep.include({ 'X-A': '1', 'X-B': '2' });

    const rotated = await fastify.webhook.services.operational.rotateSecret(auth, { id: created.id });
    expect(rotated.secret)
      .to.be.a('string')
      .and.not.match(/\*\*\*$/);

    await fastify.webhook.services.operational.remove(auth, { id: created.id });
    let missing = false;
    try {
      await fastify.webhook.services.operational.detail(auth, { id: created.id });
    } catch (error) {
      missing = true;
      expect(error.message).to.match(/不存在/);
    }
    expect(missing).to.equal(true);
  });

  it('bulkReplay 按 msgIds / endpointId 补发；clearResponseBody 清除响应体', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'bulk-app' });
    const ep1 = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep1',
      url: 'https://example.com/1',
      eventTypes: ['user.created']
    });
    const ep2 = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep2',
      url: 'https://example.com/2',
      eventTypes: ['user.created']
    });
    const message = await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { a: 1 }
    });
    expect(await fastify.webhook.models.attempt.count({ where: { messageId: message.id } })).to.equal(2);

    const scoped = await fastify.webhook.services.attempt.bulkReplay(auth, {
      msgIds: [message.id],
      endpointId: ep1.id
    });
    expect(scoped.replayed).to.equal(1);

    const attempt = await fastify.webhook.models.attempt.findOne({ where: { messageId: message.id, endpointId: ep1.id } });
    await attempt.update({ responseBody: '{"leak":true}', responseHeaders: { 'content-type': 'application/json' } });
    const cleared = await fastify.webhook.services.attempt.clearResponseBody(auth, { ids: [attempt.id] });
    expect(cleared.cleared).to.equal(1);
    await attempt.reload();
    expect(attempt.responseBody).to.equal(null);
    expect(attempt.responseHeaders).to.deep.equal({});

    // aborted 无端点 → 建端点后 bulkReplay 应补上
    const bare = await fastify.webhook.services.application.create(auth, { name: 'bare-app' });
    const aborted = await fastify.webhook.services.message.create(auth, {
      applicationId: bare.id,
      type: 'user.created',
      payload: { a: 1 }
    });
    expect(aborted.status).to.equal('aborted');
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: bare.id,
      name: 'late',
      url: 'https://example.com/late',
      eventTypes: ['user.created']
    });
    const replayed = await fastify.webhook.services.attempt.bulkReplay(auth, { msgIds: [aborted.id] });
    expect(replayed.replayed).to.equal(1);
    expect((await fastify.webhook.services.message.detail(auth, { id: aborted.id })).status).to.equal('pending');
    expect(ep2.id).to.be.ok;
  });

  it('overview 支持 endpointId 过滤投递', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'ep-filter-app' });
    const ep1 = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep1',
      url: 'https://example.com/1',
      eventTypes: ['user.created']
    });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'ep2',
      url: 'https://example.com/2',
      eventTypes: ['user.created']
    });
    await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { a: 1 }
    });

    const all = await fastify.webhook.services.stats.overview(auth, {});
    expect(all.attempts.total).to.equal(2);
    const scoped = await fastify.webhook.services.stats.overview(auth, { endpointId: ep1.id });
    expect(scoped.attempts.total).to.equal(1);
    expect(scoped.endpoints.total).to.equal(1);

    const health = await fastify.webhook.services.stats.endpointHealth(auth, { endpointId: ep1.id });
    expect(health.endpointId).to.equal(ep1.id);
    expect(health.attempts.total).to.equal(1);
    expect(health.attempts).to.have.property('successRatio');
  });

  it('sink detail / 窄写后可读回完整 config 与 transformation', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const stream = await fastify.webhook.services.stream.createStream(auth, { name: 'readable-stream' });
    const sink = await fastify.webhook.services.stream.createSink(auth, stream.id, {
      type: 'datadog',
      config: { url: 'https://example.com/sink', headers: { A: '1' } }
    });

    await fastify.webhook.services.stream.saveSinkHeaders(auth, {
      id: sink.id,
      streamId: stream.id,
      headers: { B: '2' }
    });
    await fastify.webhook.services.stream.saveSinkTransformation(auth, {
      id: sink.id,
      streamId: stream.id,
      transformation: { code: 'return events;' }
    });

    const detail = await fastify.webhook.services.stream.getSink(auth, { id: sink.id, streamId: stream.id });
    expect(detail.config.headers).to.deep.include({ A: '1', B: '2' });
    expect(detail.transformation).to.deep.equal({ code: 'return events;' });
    const listed = await fastify.webhook.services.stream.listSinks(auth, { streamId: stream.id });
    expect(listed[0].config.headers.B).to.equal('2');
  });

  it('polling seek 回退后可再次消费同一批', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'poll-seek-app' });
    const endpoint = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'poll',
      kind: 'polling',
      eventTypes: ['user.created']
    });
    const credentials = await fastify.webhook.services.polling.createCredentials(auth, endpoint.id);
    const token = credentials.url.split('/').pop();
    await fastify.webhook.services.message.create(auth, {
      applicationId: app.id,
      type: 'user.created',
      payload: { a: 1 }
    });

    const first = await fastify.webhook.services.polling.consume({
      token,
      apiKey: credentials.apiKey,
      consumerId: 'worker-seek',
      batchSize: 10
    });
    expect(first.messages.length).to.be.at.least(1);
    const commitOffset = first.nextOffset;
    await fastify.webhook.services.polling.commit({
      token,
      apiKey: credentials.apiKey,
      consumerId: 'worker-seek',
      offset: commitOffset
    });

    const seeked = await fastify.webhook.services.polling.seek({
      token,
      apiKey: credentials.apiKey,
      consumerId: 'worker-seek',
      offset: '0'
    });
    expect(seeked.reset).to.be.at.least(1);
    expect(seeked.offset).to.equal('0');

    const again = await fastify.webhook.services.polling.consume({
      token,
      apiKey: credentials.apiKey,
      consumerId: 'worker-seek',
      batchSize: 10
    });
    expect(again.messages.length).to.be.at.least(1);
  });

  it('environment export / import 快照可重建端点并返回新密钥', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const env = await fastify.webhook.services.environment.create(auth, { name: 'staging', uid: 'env-staging' });
    const app = await fastify.webhook.services.application.create(auth, {
      name: 'snap-app',
      uid: 'app-snap',
      environmentId: env.id
    });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'hook',
      uid: 'ep-snap',
      url: 'https://example.com/hook',
      eventTypes: ['user.created'],
      headers: { 'X-Env': 'staging' }
    });

    const snapshot = await fastify.webhook.services.environment.exportSnapshot(auth, { id: env.id });
    expect(snapshot.endpoints[0].secret).to.equal('***');
    expect(snapshot.endpoints[0].headers['X-Env']).to.equal('staging');

    const dry = await fastify.webhook.services.environment.importSnapshot(auth, {
      snapshot,
      mode: 'create',
      dryRun: true
    });
    expect(dry.dryRun).to.equal(true);
    expect(dry.secrets).to.deep.equal([]);

    snapshot.environment.uid = 'env-prod';
    snapshot.environment.name = 'production';
    snapshot.applications[0].uid = 'app-prod';
    snapshot.endpoints[0].uid = 'ep-prod';
    const imported = await fastify.webhook.services.environment.importSnapshot(auth, {
      snapshot,
      mode: 'create'
    });
    expect(imported.secrets).to.have.length(1);
    expect(imported.secrets[0].secret).to.be.a('string').and.not.equal('***');
    expect(imported.plan.endpoints.some(item => item.action === 'create')).to.equal(true);

    const again = await fastify.webhook.services.environment.importSnapshot(auth, {
      snapshot,
      mode: 'upsert',
      targetEnvironmentId: imported.environmentId
    });
    expect(again.plan.endpoints.every(item => item.action !== 'create' || item.action === 'update' || item.action === 'skip')).to.equal(true);
  });

  it('端点限流把超额投递推迟到下一轮，不阻塞也不强行发送', async () => {
    let calls = 0;
    fastify = await buildApp({
      allowPrivateUrl: true,
      httpClient: {
        inject: async () => {
          calls += 1;
          return { statusCode: 200, headers: {}, body: 'ok' };
        }
      }
    });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'throttle-app' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: String(app.id),
      name: 'throttle-ep',
      url: 'https://example.com/throttle',
      eventTypes: ['throttle.test'],
      throttleRate: 1
    });
    for (let i = 0; i < 3; i += 1) {
      await fastify.webhook.services.message.create(auth, { applicationId: String(app.id), type: 'throttle.test', payload: { i } });
    }

    const run = await fastify.webhook.services.delivery.runDue(200);
    expect(calls).to.equal(1);
    expect(run.results.filter(item => item.success).length).to.equal(1);
    expect(run.results.filter(item => item.reason === 'throttle-wait').length).to.equal(2);

    const deferred = await fastify.webhook.models.attempt.findAll({ where: { status: 'pending' } });
    expect(deferred.length).to.equal(2);
    deferred.forEach(item => {
      expect(new Date(item.nextAttemptAt).getTime()).to.be.greaterThan(Date.now());
    });
  });

  it('HTTP 5xx 失败会写入可读错误，便于排障', async () => {
    fastify = await buildApp({
      allowPrivateUrl: true,
      httpClient: { inject: async () => ({ statusCode: 503, headers: {}, body: 'unavailable' }) }
    });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'http-err-app' });
    await fastify.webhook.services.endpoint.create(auth, {
      applicationId: String(app.id),
      name: 'http-err-ep',
      url: 'https://example.com/err',
      eventTypes: ['http.err']
    });
    const message = await fastify.webhook.services.message.create(auth, { applicationId: String(app.id), type: 'http.err', payload: {} });
    const attempt = await fastify.webhook.models.attempt.findOne({ where: { messageId: message.id } });
    await fastify.webhook.services.delivery.dispatch('tenant_test', attempt.id);
    const updated = await fastify.webhook.models.attempt.findByPk(attempt.id);
    expect(updated.error).to.equal('HTTP 503');
    expect(updated.status).to.equal('retrying');
  });

  it('创建端点返回明文密钥一次，后续详情与列表脱敏', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const app = await fastify.webhook.services.application.create(auth, { name: 'secret-app' });
    const created = await fastify.webhook.services.endpoint.create(auth, {
      applicationId: String(app.id),
      name: 'secret-ep',
      url: 'https://example.com/secret',
      eventTypes: ['secret.test']
    });
    expect(created.secret).to.match(/^whsec_/);
    expect(created.secret).to.not.contain('***');

    const detail = await fastify.webhook.services.endpoint.detail(auth, { id: created.id });
    expect(detail.secret).to.match(/\*\*\*$/);

    const list = await fastify.webhook.services.endpoint.list(auth, { applicationId: String(app.id) });
    expect(list.pageData[0].secret).to.match(/\*\*\*$/);
  });

  it('环境导入遇到已占用 uid 会自动让位，而不是撞唯一键失败', async () => {
    fastify = await buildApp({ allowPrivateUrl: true });
    const auth = { tenantId: 'tenant_test' };
    const services = fastify.webhook.services;
    const env = await services.environment.create(auth, { name: 'clone-src', uid: 'env-clone-src' });
    const app = await services.application.create(auth, {
      name: 'clone-app',
      uid: 'app-clone-src',
      environmentId: env.id
    });
    await services.endpoint.create(auth, {
      applicationId: app.id,
      name: 'clone-ep',
      uid: 'ep-clone-src',
      url: 'https://example.com/clone-src',
      eventTypes: ['clone.evt']
    });

    // 原样导入同一份快照（不改 uid），源环境的 uid 都还在
    const snapshot = await services.environment.exportSnapshot(auth, { id: env.id });
    const imported = await services.environment.importSnapshot(auth, { snapshot, mode: 'create' });

    expect(imported.secrets).to.have.length(1);
    const envPlan = imported.plan.environment;
    expect(envPlan.uid).to.not.equal('env-clone-src');
    expect(envPlan.remappedFrom).to.equal('env-clone-src');

    const appPlan = imported.plan.applications.find(item => item.action === 'create');
    expect(appPlan.uid).to.not.equal('app-clone-src');
    expect(appPlan.remappedFrom).to.equal('app-clone-src');

    const epPlan = imported.plan.endpoints.find(item => item.action === 'create');
    expect(epPlan.uid).to.not.equal('ep-clone-src');
    expect(epPlan.remappedFrom).to.equal('ep-clone-src');

    // 源环境与新环境各有一份，uid 不重复
    const endpoints = await fastify.webhook.models.endpoint.findAll({ where: { name: 'clone-ep' } });
    expect(endpoints).to.have.length(2);
    expect(new Set(endpoints.map(item => item.uid)).size).to.equal(2);
  });
});
