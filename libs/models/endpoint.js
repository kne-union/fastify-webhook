module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    applicationId: definePrimaryType('applicationId', { allowNull: false, comment: '所属应用 ID' }),
    uid: { type: DataTypes.STRING, comment: '外部端点 ID' },
    name: { type: DataTypes.STRING, comment: '端点名称' },
    direction: { type: DataTypes.ENUM('inbound', 'outbound'), defaultValue: 'outbound', comment: '方向：接收/投递' },
    type: { type: DataTypes.STRING, defaultValue: 'http', comment: '端点协议类型' },
    kind: { type: DataTypes.ENUM('http', 'fifo', 'polling', 'sink'), defaultValue: 'http', comment: '端点形态' },
    url: { type: DataTypes.TEXT, comment: '接收 URL' },
    secret: { type: DataTypes.STRING, comment: '签名密钥（加密存储，列表脱敏）' },
    version: { type: DataTypes.INTEGER, defaultValue: 1, comment: '密钥版本' },
    eventTypes: { type: DataTypes.JSON, defaultValue: [], comment: '订阅的事件类型，空表示全部' },
    channels: { type: DataTypes.JSON, defaultValue: [], comment: '订阅的 channels' },
    headers: { type: DataTypes.JSON, defaultValue: {}, comment: '自定义请求头' },
    throttleRate: { type: DataTypes.INTEGER, comment: '端点级限流（messages/sec），覆盖应用级' },
    status: { type: DataTypes.ENUM('active', 'disabled', 'paused'), defaultValue: 'active', comment: '端点状态' },
    rate: { type: DataTypes.DOUBLE, comment: 'FIFO 批量大小 / 发送速率' },
    expireAt: { type: DataTypes.DATE, comment: '过期时间' },
    options: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展配置：outboundAuth(kne-oidc)、mTLS、Basic、强制 HTTPS、重试开关等' },
    disabledReason: { type: DataTypes.STRING, comment: '自动禁用原因' },
    lastFailureAt: { type: DataTypes.DATE, comment: '最近一次失败时间' },
    firstFailureAt: { type: DataTypes.DATE, comment: '自动禁用统计窗口起点' },
    failureCount: { type: DataTypes.INTEGER, defaultValue: 0, comment: '连续失败次数' },
    description: { type: DataTypes.TEXT, comment: '端点描述' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展元数据' }
  },
  options: {
    comment: 'Webhook 端点',
    indexes: [
      { fields: ['tenant_id', 'application_id'] },
      { fields: ['uid'], unique: true },
      { fields: ['application_id', 'status'] },
      { fields: ['status'] }
    ]
  }
});
