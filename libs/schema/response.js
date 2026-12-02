// 响应 schema 仅用于 OpenAPI 文档：字段可空、允许额外字段，避免序列化改变实际输出
const str = description => ({ type: 'string', nullable: true, description });
const num = description => ({ type: 'number', nullable: true, description });
const bool = description => ({ type: 'boolean', nullable: true, description });
const any = description => ({ description });
const obj = (description, properties = {}) => ({ type: 'object', nullable: true, additionalProperties: true, description, properties });
const list = (description, items) => ({ type: 'array', nullable: true, description, items });
const success = (description, schema) => ({ 200: Object.assign({}, schema || { type: 'object', additionalProperties: true }, { description }) });
const empty = description => success(description || '操作成功，返回空对象');

const pagination = (description, itemSchema, itemName) => ({
  type: 'object',
  additionalProperties: true,
  description,
  properties: {
    pageData: list(`${itemName}列表`, itemSchema),
    totalCount: num('符合条件的总数')
  }
});

const application = obj('应用（消费者）', {
  id: any('应用 ID'),
  uid: str('外部消费者 ID'),
  name: str('应用名称'),
  description: str('描述'),
  throttleRate: num('应用级限流 messages/sec'),
  status: str('状态：active / disabled'),
  region: str('数据驻留区域'),
  metadata: any('扩展元数据')
});

const endpoint = obj('端点', {
  id: any('端点 ID'),
  applicationId: any('应用 ID'),
  uid: str('外部端点 ID'),
  name: str('端点名称'),
  direction: str('方向：inbound / outbound'),
  kind: str('形态：http / fifo / polling / sink'),
  url: str('接收 URL'),
  secret: str('签名密钥（脱敏）'),
  version: num('密钥版本'),
  eventTypes: any('订阅的事件类型'),
  channels: any('订阅的 channels'),
  headers: any('自定义请求头'),
  throttleRate: num('端点级限流'),
  status: str('状态：active / disabled / paused'),
  rate: num('FIFO 批量大小'),
  expireAt: any('过期时间'),
  options: any('扩展配置'),
  metadata: any('扩展元数据')
});

const message = obj('消息', {
  id: any('消息 ID'),
  applicationId: any('应用 ID'),
  uid: str('外部消息 ID'),
  eventId: str('业务事件 ID'),
  type: str('事件类型'),
  channels: any('channels'),
  payload: any('payload'),
  status: str('状态：pending / sending / success / failed / aborted'),
  region: str('区域'),
  source: str('来源'),
  metadata: any('扩展元数据'),
  createdAt: any('创建时间')
});

const attempt = obj('投递尝试记录', {
  id: any('记录 ID'),
  messageId: any('消息 ID'),
  endpointId: any('端点 ID'),
  webhookId: str('webhook-id'),
  requestHeaders: any('请求头'),
  requestBody: str('原始请求体'),
  responseStatus: num('响应状态码'),
  responseBody: str('响应内容'),
  error: str('错误信息'),
  status: str('状态：pending / success / failed / retrying'),
  startAt: any('开始时间'),
  endAt: any('结束时间'),
  duration: num('耗时毫秒'),
  retryCount: num('重试次数'),
  nextAttemptAt: any('下次重试时间'),
  canceled: bool('是否被变换取消')
});

const eventType = obj('事件类型', {
  id: any('ID'),
  name: str('事件类型名'),
  displayName: str('展示名称'),
  description: str('描述'),
  descriptionTranslations: any('多语言描述'),
  schema: any('JSON Schema Draft 7'),
  examples: any('示例列表'),
  featureFlags: any('feature flags'),
  groupName: str('分组'),
  status: str('状态')
});

const channel = obj('Channel', {
  id: any('Channel ID'),
  applicationId: any('所属应用 ID'),
  name: str('Channel 名称'),
  description: str('描述')
});

module.exports = {
  str,
  num,
  bool,
  any,
  obj,
  list,
  success,
  empty,
  pagination,
  application,
  endpoint,
  message,
  attempt,
  eventType,
  channel,
  applicationList: pagination('应用列表', application, '应用'),
  endpointList: pagination('端点列表', endpoint, '端点'),
  messageList: pagination('消息列表', message, '消息'),
  attemptList: pagination('投递记录列表', attempt, '记录'),
  eventTypeList: pagination('事件类型列表', eventType, '事件类型'),
  channelList: pagination('Channel 列表', channel, 'Channel')
};
