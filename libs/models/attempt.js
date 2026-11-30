module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    messageId: definePrimaryType('messageId', { allowNull: false, comment: '消息 ID' }),
    endpointId: definePrimaryType('endpointId', { allowNull: false, comment: '端点 ID' }),
    webhookId: { type: DataTypes.STRING, comment: '投递使用的 webhook-id（重放时沿用）' },
    requestHeaders: { type: DataTypes.JSON, defaultValue: {}, comment: '请求头' },
    requestBody: { type: DataTypes.TEXT, comment: '请求体（原始）' },
    transformedBody: { type: DataTypes.TEXT, comment: '变换后请求体' },
    responseStatus: { type: DataTypes.INTEGER, comment: '响应状态码' },
    responseHeaders: { type: DataTypes.JSON, defaultValue: {}, comment: '响应头' },
    responseBody: { type: DataTypes.TEXT, comment: '响应内容（截断）' },
    error: { type: DataTypes.TEXT, comment: '错误信息' },
    status: {
      type: DataTypes.ENUM('pending', 'sending', 'success', 'failed', 'retrying'),
      defaultValue: 'pending',
      comment: '尝试状态；sending 表示已被某实例抢占执行中'
    },
    startAt: { type: DataTypes.DATE, comment: '开始时间' },
    endAt: { type: DataTypes.DATE, comment: '结束时间' },
    duration: { type: DataTypes.INTEGER, comment: '耗时毫秒' },
    retryCount: { type: DataTypes.INTEGER, defaultValue: 0, comment: '第几次重试（0 为首次）' },
    nextAttemptAt: { type: DataTypes.DATE, comment: '下次重试时间' },
    canceled: { type: DataTypes.BOOLEAN, defaultValue: false, comment: '是否被变换脚本取消' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展元数据' }
  },
  options: {
    comment: 'Webhook 投递尝试记录',
    indexes: [
      { fields: ['tenant_id', 'message_id', 'endpoint_id'] },
      { fields: ['tenant_id', 'status'] },
      // 概览投递统计：tenant + created_at 范围；部分索引只覆盖未软删行（PG / SQLite）
      { fields: ['tenant_id', 'created_at'], where: { deleted_at: null } },
      { fields: ['next_attempt_at', 'status'] },
      { fields: ['endpoint_id', 'created_at'] }
    ]
  }
});
