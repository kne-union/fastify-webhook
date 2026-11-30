module.exports = ({ DataTypes, definePrimaryType, options }) => ({
  model: {
    tenantId: { type: DataTypes.STRING, allowNull: false, defaultValue: '', comment: '租户 ID，空字符串表示全局' },
    url: { type: DataTypes.TEXT, allowNull: false, comment: '运营 webhook 接收 URL' },
    eventTypes: { type: DataTypes.JSON, defaultValue: [], comment: '订阅的运营事件类型' },
    secret: { type: DataTypes.STRING, comment: '签名密钥（加密存储）' },
    headers: { type: DataTypes.JSON, defaultValue: {}, comment: '出站自定义请求头' },
    status: { type: DataTypes.ENUM('active', 'disabled'), defaultValue: 'active', comment: '状态' }
  },
  options: {
    comment: 'Webhook 运营事件订阅',
    indexes: [{ fields: ['tenant_id', 'status'] }]
  }
});
