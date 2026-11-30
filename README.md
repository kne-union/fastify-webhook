# fastify-webhook

### 描述

Fastify Webhook 引擎：应用 / 端点 / 消息 / 投递 / 重试 / Ingest / Stream / Polling / Portal / Play 调试器的全量实现，签名对齐 Standard Webhooks。

### 安装

```shell
npm i --save @kne/fastify-webhook
```

### 概述

详见 `doc/summary.md`。更完整的 API 说明见 `doc/api.md`。可用 `npm run build:md` 将文档生成到本 README。

### 基础配置

```javascript
const fastify = require('fastify')();

fastify.register(require('@kne/fastify-sequelize'), {
  db: { dialect: 'sqlite', storage: ':memory:' }
});

fastify.register(require('@kne/fastify-webhook'), {
  prefix: '/api/v1/webhook',
  dbTableNamePrefix: 't_webhook_',
  getTenantId: request => request.tenantId || '',
  // 生产默认 false；本地/测试可传 true 做 sync alter
  autoUpgrade: false
});
```

### 版本说明

`1.0.0` 相对旧版 `0.1.3`（client/invocation 薄模型）为**破坏性升级**，数据模型与 API 面全面替换，请按新文档接入。
