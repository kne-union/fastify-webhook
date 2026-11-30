module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    streamId: definePrimaryType('streamId', { allowNull: false, comment: 'Stream ID' }),
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    type: { type: DataTypes.STRING, allowNull: false, comment: 'Sink 类型' },
    uid: { type: DataTypes.STRING, comment: '外部 Sink ID' },
    config: { type: DataTypes.JSON, defaultValue: {}, comment: 'Sink 目标配置' },
    batchSize: { type: DataTypes.INTEGER, defaultValue: 100, comment: '批大小' },
    maxWaitSecs: { type: DataTypes.INTEGER, defaultValue: 5, comment: '最大等待秒数' },
    eventTypes: { type: DataTypes.JSON, defaultValue: [], comment: '订阅的事件类型' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '元数据' },
    transformation: { type: DataTypes.JSON, comment: '批次变换配置' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' },
    lastProcessedAt: { type: DataTypes.DATE, comment: '上次处理时间' }
  },
  options: {
    comment: 'Webhook Sink',
    indexes: [{ fields: ['tenant_id', 'stream_id', 'uid'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'stream_id', 'status'] }]
  }
});
