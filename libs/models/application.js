module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    environmentId: definePrimaryType('environmentId', { comment: '所属环境 ID' }),
    uid: { type: DataTypes.STRING, comment: '外部消费者 ID，可直接替代应用 ID' },
    name: { type: DataTypes.STRING, allowNull: false, comment: '应用名称' },
    description: { type: DataTypes.STRING, comment: '应用描述' },
    throttleRate: { type: DataTypes.INTEGER, comment: '应用级限流（messages/sec）' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '应用状态' },
    region: { type: DataTypes.STRING, comment: '数据驻留区域' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展元数据' }
  },
  options: {
    comment: 'Webhook 应用（消费者）',
    indexes: [{ fields: ['tenant_id', 'uid'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'status'] }, { fields: ['environment_id'] }]
  }
});
