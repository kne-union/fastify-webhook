module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    name: { type: DataTypes.STRING, allowNull: false, comment: '环境名称' },
    region: { type: DataTypes.STRING, defaultValue: 'default', comment: '部署区域（数据驻留）' },
    uid: { type: DataTypes.STRING, comment: '外部业务键（租户内唯一）' },
    settings: { type: DataTypes.JSON, defaultValue: {}, comment: '环境设置：重试/变换/高级目标/自动禁用开关/保留策略' }
  },
  options: {
    comment: 'Webhook 环境（顶层隔离单元）',
    indexes: [{ fields: ['tenant_id', 'uid'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'region'] }]
  }
});
