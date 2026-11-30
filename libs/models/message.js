module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    applicationId: definePrimaryType('applicationId', { allowNull: false, comment: '所属应用 ID' }),
    environmentId: definePrimaryType('environmentId', { comment: '所属环境 ID' }),
    uid: { type: DataTypes.STRING, comment: '外部消息 ID' },
    eventId: { type: DataTypes.STRING, comment: '业务事件 ID（应用内唯一，用于映射）' },
    type: { type: DataTypes.STRING, allowNull: false, comment: '事件类型，如 user.signup' },
    channels: { type: DataTypes.JSON, defaultValue: [], comment: '消息 channels' },
    payload: { type: DataTypes.JSON, comment: '消息 payload' },
    rawBody: { type: DataTypes.TEXT, comment: '原始请求体（签名与重放使用）' },
    payloadRetentionPeriod: { type: DataTypes.INTEGER, comment: 'payload 保留天数（覆盖环境默认）' },
    status: { type: DataTypes.ENUM('pending', 'sending', 'success', 'failed', 'aborted'), defaultValue: 'pending', comment: '消息状态' },
    region: { type: DataTypes.STRING, comment: '数据驻留区域' },
    source: { type: DataTypes.STRING, defaultValue: 'api', comment: '消息来源：api / ingest / operational / play' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展元数据' }
  },
  options: {
    comment: 'Webhook 消息',
    indexes: [
      { fields: ['tenant_id', 'application_id', 'created_at'] },
      { fields: ['tenant_id', 'event_id'], unique: true },
      { fields: ['tenant_id', 'type'] },
      { fields: ['status'] }
    ]
  }
});
