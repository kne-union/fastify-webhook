module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    endpointId: definePrimaryType('endpointId', { allowNull: false, comment: '端点 ID' }),
    code: { type: DataTypes.TEXT, comment: 'JavaScript handler 代码' },
    enabled: { type: DataTypes.BOOLEAN, defaultValue: true, comment: '是否启用' },
    variables: { type: DataTypes.JSON, defaultValue: {}, comment: '环境变量' }
  },
  options: {
    comment: 'Webhook Transformation 脚本',
    indexes: [{ fields: ['tenant_id', 'endpoint_id'], unique: true, where: { deleted_at: null } }]
  }
});
