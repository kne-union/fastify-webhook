module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    key: { type: DataTypes.STRING, allowNull: false, comment: '幂等键' },
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    endpoint: { type: DataTypes.STRING, comment: '接口标识，避免不同接口共用 key' },
    fingerprint: { type: DataTypes.STRING, comment: '请求体指纹，防止同 key 不同请求' },
    response: { type: DataTypes.JSON, comment: '缓存的响应' },
    expiresAt: { type: DataTypes.DATE, allowNull: false, comment: '过期时间（12 小时）' }
  },
  options: {
    comment: 'Webhook 幂等记录',
    indexes: [{ fields: ['tenant_id', 'endpoint', 'key'], unique: true, where: { deleted_at: null } }, { fields: ['expires_at'] }]
  }
});
