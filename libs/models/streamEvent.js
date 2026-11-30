module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    streamId: definePrimaryType('streamId', { allowNull: false, comment: 'Stream ID' }),
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    eventType: { type: DataTypes.STRING, allowNull: false, comment: '事件类型' },
    payload: { type: DataTypes.JSON, comment: '事件 payload' },
    consumed: { type: DataTypes.BOOLEAN, defaultValue: false, comment: '是否已被所有 sink 消费' },
    createdAt: { type: DataTypes.DATE, defaultValue: DataTypes.NOW, comment: '写入时间' }
  },
  options: {
    comment: 'Webhook Stream 事件',
    indexes: [{ fields: ['tenant_id', 'stream_id', 'consumed', 'created_at'] }, { fields: ['tenant_id', 'stream_id', 'event_type'] }]
  }
});
