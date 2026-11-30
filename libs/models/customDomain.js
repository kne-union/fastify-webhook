module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    service: { type: DataTypes.ENUM('ingest', 'portal', 'catalog', 'polling', 'mcp'), allowNull: false, comment: '服务类型' },
    domain: { type: DataTypes.STRING, allowNull: false, comment: '自定义域名' },
    region: { type: DataTypes.STRING, comment: '区域（区域型服务按此路由）' },
    cnameTarget: { type: DataTypes.STRING, comment: 'CNAME 目标' },
    status: { type: DataTypes.ENUM('pending', 'verified', 'failed'), defaultValue: 'pending', comment: '验证状态' },
    tlsStatus: { type: DataTypes.ENUM('pending', 'issued', 'failed'), defaultValue: 'pending', comment: 'TLS 证书状态' }
  },
  options: {
    comment: 'Webhook 自定义域名',
    indexes: [{ fields: ['tenant_id', 'domain'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'service', 'status'] }]
  }
});
