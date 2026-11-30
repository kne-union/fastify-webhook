module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    webhookId: { type: DataTypes.STRING, allowNull: false, comment: '入站 webhook-id' },
    source: { type: DataTypes.STRING, comment: '来源：inbound / ingest' },
    type: { type: DataTypes.STRING, comment: '事件类型' },
    status: { type: DataTypes.ENUM('received', 'processed', 'failed'), defaultValue: 'received', comment: '处理状态' },
    requestBody: { type: DataTypes.TEXT, comment: '原始请求体' },
    requestHeaders: { type: DataTypes.JSON, defaultValue: {}, comment: '请求头' },
    error: { type: DataTypes.TEXT, comment: '错误信息' },
    receivedAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW, comment: '接收时间' }
  },
  options: {
    comment: 'Webhook 入站去重记录',
    indexes: [{ fields: ['tenant_id', 'webhook_id', 'source'], unique: true, where: { deleted_at: null } }, { fields: ['received_at'] }]
  }
});
