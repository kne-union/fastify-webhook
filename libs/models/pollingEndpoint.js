module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    endpointId: definePrimaryType('endpointId', { allowNull: false, comment: '端点 ID' }),
    tokenHash: { type: DataTypes.STRING, comment: '拉取 URL token 哈希' },
    apiKeyHash: { type: DataTypes.STRING, comment: 'API Key 哈希' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook Polling Endpoint 凭证',
    indexes: [{ fields: ['tenant_id', 'endpoint_id'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'token_hash'] }]
  }
});
