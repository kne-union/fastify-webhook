'use strict';

/**
 * Sink 适配器接口：
 *   deliver(context, events, config) -> { success, ... }
 * context 提供 fetch/log 等能力，便于测试注入。
 */

const formatEvents = (events, format = 'jsonl') => {
  if (format === 'raw') {
    return events.map(item => item.payload).join('\n');
  }
  if (format === 'json') {
    return JSON.stringify(events.map(item => ({ eventType: item.eventType, payload: item.payload })));
  }
  return events
    .map(item => JSON.stringify({ eventType: item.eventType, payload: item.payload }))
    .join('\n');
};

const httpSink = async (context, events, config) => {
  const body = formatEvents(events, config.format || 'jsonl');
  const headers = Object.assign({ 'content-type': 'application/x-ndjson' }, config.headers || {});
  const response = await context.fetch(config.url, {
    method: 'POST',
    headers,
    body
  });
  return { success: response.status >= 200 && response.status < 300, status: response.status };
};

const adapters = {
  // HTTP 通用（datadog / clickHouse / 自建收集器常走 HTTP 接口）
  datadog: httpSink,
  clickHouse: httpSink,
  amazonS3: async (context, events, config) => {
    // 通过 S3 Presigned URL 或兼容 S3 的 HTTP 端点写入
    const body = formatEvents(events, config.format || 'jsonl');
    const key = (config.key || 'events/{{date}}.jsonl').replace('{{date}}', new Date().toISOString().slice(0, 10));
    const url = `${config.endpoint}/${config.bucket}/${key}`;
    const response = await context.fetch(url, { method: 'PUT', headers: config.headers || {}, body });
    return { success: response.status >= 200 && response.status < 300, key };
  },
  azureBlob: async (context, events, config) => {
    const body = formatEvents(events, config.format || 'jsonl');
    const url = `${config.endpoint}/${config.container}/${config.blob || 'events.jsonl'}`;
    const response = await context.fetch(url, { method: 'PUT', headers: config.headers || {}, body });
    return { success: response.status >= 200 && response.status < 300 };
  },
  googleCloudStorage: async (context, events, config) => {
    const body = formatEvents(events, config.format || 'jsonl');
    const url = `${config.endpoint || 'https://storage.googleapis.com/upload/storage/v1'}/${config.bucket}/o?uploadType=media&name=${encodeURIComponent(config.object || 'events.jsonl')}`;
    const response = await context.fetch(url, { method: 'POST', headers: config.headers || {}, body });
    return { success: response.status >= 200 && response.status < 300 };
  },
  amazonSQS: async (context, events, config) => {
    const body = formatEvents(events, 'json');
    const response = await context.fetch(config.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        Action: 'SendMessage',
        MessageBody: body,
        QueueUrl: config.queueUrl,
        Version: '2012-11-05'
      }).toString()
    });
    return { success: response.status >= 200 && response.status < 300 };
  },
  snowflake: async (context, events, config) => {
    // 通过 Snowflake Ingest SDK 的 HTTP API 上传
    const body = formatEvents(events, 'jsonl');
    const response = await context.fetch(config.endpoint, { method: 'POST', headers: config.headers || {}, body });
    return { success: response.status >= 200 && response.status < 300 };
  },
  bigQuery: async (context, events, config) => {
    const body = JSON.stringify({ rows: events.map(item => ({ json: item.payload })) });
    const url = `https://bigquery.googleapis.com/bigquery/v2/projects/${config.projectId}/datasets/${config.datasetId}/tables/${config.tableId}/insertAll`;
    const response = await context.fetch(url, { method: 'POST', headers: config.headers || {}, body });
    return { success: response.status >= 200 && response.status < 300 };
  },
  rabbitMQ: async (context, events, config) => {
    const body = formatEvents(events, 'jsonl');
    const url = `${config.endpoint}/api/exchanges/${encodeURIComponent(config.vhost || '%2F')}/${config.exchange}/publish`;
    const response = await context.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ routing_key: config.routingKey || '', payload: Buffer.from(body).toString('base64'), payload_encoding: 'base64' })
    });
    return { success: response.status >= 200 && response.status < 300 };
  },
  eventBridge: async (context, events, config) => {
    const body = JSON.stringify({
      Entries: events.map(item => ({ Source: config.source || 'webhook', DetailType: item.eventType, Detail: JSON.stringify(item.payload) }))
    });
    const response = await context.fetch(config.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSEvents.PutEvents' },
      body
    });
    return { success: response.status >= 200 && response.status < 300 };
  }
};

module.exports = { formatEvents, adapters, httpSink };
