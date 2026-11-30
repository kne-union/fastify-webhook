module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    sourceId: definePrimaryType('sourceId', { allowNull: false, comment: 'Source ID' }),
    tokenHash: { type: DataTypes.STRING, allowNull: false, comment: 'token 哈希' },
    version: { type: DataTypes.INTEGER, defaultValue: 1, comment: 'token 版本' },
    rotatedAt: { type: DataTypes.DATE, comment: '轮换时间' },
    expiresAt: { type: DataTypes.DATE, comment: '过期时间（旧 token 保留 24 小时）' },
    status: { type: DataTypes.ENUM('active', 'expired'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook Ingest Token',
    indexes: [{ fields: ['tenant_id', 'source_id', 'token_hash'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'expires_at'] }]
  }
});
