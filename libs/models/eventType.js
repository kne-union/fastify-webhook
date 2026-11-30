module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    name: { type: DataTypes.STRING, allowNull: false, comment: '事件类型名，如 user.signup' },
    displayName: { type: DataTypes.STRING, comment: '展示名称（事件目录公开访问必填）' },
    description: { type: DataTypes.TEXT, comment: '事件描述' },
    descriptionTranslations: { type: DataTypes.JSON, defaultValue: {}, comment: '多语言描述（BCP-47）' },
    schema: { type: DataTypes.JSON, comment: 'JSON Schema Draft 7' },
    examples: { type: DataTypes.JSON, defaultValue: [], comment: '示例 payload 列表' },
    featureFlags: { type: DataTypes.JSON, defaultValue: [], comment: '可见性 feature flags（不影响投递）' },
    groupName: { type: DataTypes.STRING, comment: '事件分组名' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' },
    metadata: { type: DataTypes.JSON, defaultValue: {}, comment: '扩展元数据' }
  },
  options: {
    comment: 'Webhook 事件类型',
    indexes: [{ fields: ['tenant_id', 'name'], unique: true, where: { deleted_at: null } }, { fields: ['tenant_id', 'status'] }]
  }
});
