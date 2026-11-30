module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    applicationId: definePrimaryType('applicationId', { allowNull: false, comment: '应用 ID' }),
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    tokenHash: { type: DataTypes.STRING, allowNull: false, comment: 'magic link token 哈希' },
    sessionId: { type: DataTypes.STRING, comment: '会话标识，用于批量失效' },
    featureFlags: { type: DataTypes.JSON, defaultValue: [], comment: '可见事件 feature flags' },
    next: { type: DataTypes.STRING, comment: '落地页' },
    branding: { type: DataTypes.JSON, defaultValue: {}, comment: '白标参数' },
    expiresAt: { type: DataTypes.DATE, allowNull: false, comment: '过期时间' },
    usedAt: { type: DataTypes.DATE, comment: '首次使用时间' },
    status: { type: DataTypes.ENUM('active', 'expired'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook App Portal 会话',
    indexes: [{ fields: ['tenant_id', 'token_hash'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'application_id', 'session_id'] }, { fields: ['expires_at'] }]
  }
});
