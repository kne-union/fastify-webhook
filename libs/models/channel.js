module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    applicationId: definePrimaryType('applicationId', { comment: '所属应用 ID（空表示租户级）' }),
    name: { type: DataTypes.STRING, allowNull: false, comment: 'channel 名称（大小写敏感）' },
    description: { type: DataTypes.STRING, comment: '描述' }
  },
  options: {
    comment: 'Webhook Channel',
    indexes: [{ fields: ['tenant_id', 'name'] }, { fields: ['application_id'] }]
  }
});
