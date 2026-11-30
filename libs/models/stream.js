module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    name: { type: DataTypes.STRING, allowNull: false, comment: 'Stream 名称' },
    uid: { type: DataTypes.STRING, comment: '外部 Stream ID' },
    description: { type: DataTypes.STRING, comment: '描述' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook Stream',
    indexes: [{ fields: ['tenant_id', 'uid'], unique: true, where: { deleted_at: null } }]
  }
});
