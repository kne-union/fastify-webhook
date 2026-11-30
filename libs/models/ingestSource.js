module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    name: { type: DataTypes.STRING, allowNull: false, comment: 'Source 名称' },
    uid: { type: DataTypes.STRING, comment: '外部 Source ID' },
    type: { type: DataTypes.STRING, allowNull: false, comment: 'Provider 类型或 genericWebhook' },
    config: { type: DataTypes.JSON, defaultValue: {}, comment: 'Provider 配置：签名密钥、header 位置等' },
    ingestUrl: { type: DataTypes.STRING, comment: '生成的接收 URL' },
    destinations: { type: DataTypes.JSON, defaultValue: [], comment: '转发目标端点 ID 列表' },
    transformation: { type: DataTypes.JSON, comment: 'Ingest transformation 配置' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook Ingest Source',
    indexes: [{ fields: ['tenant_id', 'uid'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'type'] }]
  }
});
