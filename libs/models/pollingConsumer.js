module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    endpointId: definePrimaryType('endpointId', { allowNull: false, comment: 'Polling 端点 ID' }),
    consumerId: { type: DataTypes.STRING, allowNull: false, comment: '稳定的 consumer ID' },
    // Snowflake attempt.id 超出 Number 安全整数，offset 必须用字符串存，避免 BIGINT→JS Number 丢精度
    offset: { type: DataTypes.STRING, defaultValue: '0', comment: '已确认的消息 offset（十进制字符串）' },
    leaseExpiresAt: { type: DataTypes.DATE, comment: '租约过期时间' },
    leaseOffset: { type: DataTypes.STRING, defaultValue: '0', comment: '租约内已拉取的最大 offset（十进制字符串）' }
  },
  options: {
    comment: 'Webhook Polling Consumer 进度',
    indexes: [{ fields: ['tenant_id', 'endpoint_id', 'consumer_id'], unique: true, where: { deleted_at: null } }]
  }
});
