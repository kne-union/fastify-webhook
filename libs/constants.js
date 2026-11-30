'use strict';

// 重试计划：每次失败后开始计时（毫秒）。索引 0 表示首次失败后的立即重试。
const RETRY_SCHEDULE = [0, 5 * 1000, 5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000, 5 * 60 * 60 * 1000, 10 * 60 * 60 * 1000, 10 * 60 * 60 * 1000];

const MAX_RETRY_AFTER = 7 * 24 * 60 * 60 * 1000; // 7 天
const DELIVERY_TIMEOUT = 30 * 1000; // 30 秒
const DEFAULT_PAYLOAD_RETENTION_DAYS = 90;
const TIMESTAMP_TOLERANCE = 5 * 60 * 1000; // 5 分钟
const SECRET_PREFIX = 'whsec_';
const SIGNATURE_HEADER = 'webhook-signature';
const ID_HEADER = 'webhook-id';
const TIMESTAMP_HEADER = 'webhook-timestamp';

const MESSAGE_STATUS = ['pending', 'sending', 'success', 'failed', 'aborted'];
const ATTEMPT_STATUS = ['pending', 'sending', 'success', 'failed', 'retrying'];
const ENDPOINT_STATUS = ['active', 'disabled', 'paused'];
const ENDPOINT_KIND = ['http', 'fifo', 'polling', 'sink'];
const ENDPOINT_DIRECTION = ['inbound', 'outbound'];

const OPERATIONAL_EVENTS = ['endpoint.disabled', 'endpoint.enabled', 'message.attempt.exhausted', 'message.created', 'message.delivered', 'application.created', 'application.removed'];

const RETENTION_POLICY = ['keep', 'delete-on-delivery', 'delete-on-expiry'];

const SINK_TYPES = ['amazonS3', 'amazonSQS', 'snowflake', 'bigQuery', 'rabbitMQ', 'datadog', 'clickHouse', 'eventBridge', 'azureBlob', 'googleCloudStorage'];

const INGEST_HEADERS = {
  trailingPath: 'x-webhook-ingest-trailing-path-segments',
  query: 'x-webhook-ingest-query'
};

const CATALOG_EXTENSIONS = {
  featureFlags: 'x-webhook-feature-flags',
  groupName: 'x-webhook-group-name'
};

const SIGNATURE_SCHEME = 'v1';
const GLOBAL_TENANT_ID = '';

/**
 * Polling 端点的待消费记录不参与出站调度，nextAttemptAt 固定为远期，
 * 消费顺序由 polling.consume 按 attempt.id 递增驱动。
 */
const POLLING_HOLD_AT = new Date('9999-12-31T23:59:59.000Z');

module.exports = {
  RETRY_SCHEDULE,
  MAX_RETRY_AFTER,
  DELIVERY_TIMEOUT,
  DEFAULT_PAYLOAD_RETENTION_DAYS,
  TIMESTAMP_TOLERANCE,
  SECRET_PREFIX,
  SIGNATURE_HEADER,
  ID_HEADER,
  TIMESTAMP_HEADER,
  MESSAGE_STATUS,
  ATTEMPT_STATUS,
  ENDPOINT_STATUS,
  ENDPOINT_KIND,
  ENDPOINT_DIRECTION,
  OPERATIONAL_EVENTS,
  RETENTION_POLICY,
  SINK_TYPES,
  INGEST_HEADERS,
  CATALOG_EXTENSIONS,
  SIGNATURE_SCHEME,
  POLLING_HOLD_AT,
  GLOBAL_TENANT_ID
};
