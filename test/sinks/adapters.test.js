'use strict';

const { expect } = require('chai');
const { formatEvents, adapters, httpSink } = require('../../libs/sinks');

const events = [
  { eventType: 'order.created', payload: { id: 1 } },
  { eventType: 'order.paid', payload: { id: 2 } }
];

const mockContext = (status = 200, capture = {}) => ({
  fetch: async (url, init = {}) => {
    capture.url = url;
    capture.init = init;
    return { status };
  },
  log: { info() {}, error() {} }
});

describe('Sink 适配器', () => {
  describe('formatEvents', () => {
    it('默认输出 jsonl', () => {
      const body = formatEvents(events);
      expect(body.split('\n')).to.have.length(2);
      expect(JSON.parse(body.split('\n')[0]).eventType).to.equal('order.created');
    });

    it('format=json 输出数组 JSON', () => {
      const body = JSON.parse(formatEvents(events, 'json'));
      expect(body).to.have.length(2);
      expect(body[0].payload.id).to.equal(1);
    });

    it('format=raw 仅拼接 payload', () => {
      const body = formatEvents(events, 'raw');
      expect(body).to.equal('[object Object]\n[object Object]');
    });
  });

  describe('adapters', () => {
    it('httpSink / datadog / clickHouse 走 POST', async () => {
      const capture = {};
      const result = await adapters.datadog(mockContext(201, capture), events, {
        url: 'https://http-intake.example.com/v1/input',
        format: 'jsonl',
        headers: { 'dd-api-key': 'k' }
      });
      expect(result.success).to.equal(true);
      expect(result.status).to.equal(201);
      expect(capture.init.method).to.equal('POST');
      expect(capture.init.headers['dd-api-key']).to.equal('k');
      expect(await adapters.clickHouse(mockContext(200), events, { url: 'https://ch.example.com' })).to.include({
        success: true
      });
      expect(await httpSink(mockContext(500), events, { url: 'https://x' })).to.include({ success: false, status: 500 });
    });

    it('amazonS3 使用 PUT 与日期 key', async () => {
      const capture = {};
      const result = await adapters.amazonS3(mockContext(200, capture), events, {
        endpoint: 'https://s3.example.com',
        bucket: 'audit',
        key: 'events/{{date}}.jsonl'
      });
      expect(result.success).to.equal(true);
      expect(result.key).to.match(/^events\/\d{4}-\d{2}-\d{2}\.jsonl$/);
      expect(capture.init.method).to.equal('PUT');
      expect(capture.url).to.include('/audit/events/');
    });

    it('azureBlob / googleCloudStorage / snowflake', async () => {
      expect(await adapters.azureBlob(mockContext(201), events, { endpoint: 'https://blob', container: 'c' })).to.include({
        success: true
      });
      const gcs = {};
      await adapters.googleCloudStorage(mockContext(200, gcs), events, { bucket: 'b', object: 'o.jsonl' });
      expect(gcs.url).to.include('storage.googleapis.com');
      expect(gcs.init.method).to.equal('POST');
      expect(await adapters.snowflake(mockContext(200), events, { endpoint: 'https://sf.example.com/ingest' })).to.include({
        success: true
      });
    });

    it('amazonSQS / bigQuery / rabbitMQ / eventBridge', async () => {
      const sqs = {};
      await adapters.amazonSQS(mockContext(200, sqs), events, {
        endpoint: 'https://sqs.example.com',
        queueUrl: 'https://sqs.example.com/q'
      });
      expect(sqs.init.body).to.include('Action=SendMessage');
      expect(sqs.init.body).to.include('QueueUrl=');

      const bq = {};
      await adapters.bigQuery(mockContext(200, bq), events, { projectId: 'p', datasetId: 'd', tableId: 't' });
      expect(bq.url).to.include('bigquery.googleapis.com');
      expect(JSON.parse(bq.init.body).rows).to.have.length(2);

      const mq = {};
      await adapters.rabbitMQ(mockContext(200, mq), events, {
        endpoint: 'https://rabbit.example.com',
        exchange: 'ex',
        routingKey: 'rk'
      });
      expect(mq.url).to.include('/api/exchanges/');
      expect(JSON.parse(mq.init.body).routing_key).to.equal('rk');

      const eb = {};
      await adapters.eventBridge(mockContext(200, eb), events, { endpoint: 'https://events.example.com', source: 'wh' });
      expect(eb.init.headers['x-amz-target']).to.equal('AWSEvents.PutEvents');
      expect(JSON.parse(eb.init.body).Entries[0].Source).to.equal('wh');
    });
  });
});
