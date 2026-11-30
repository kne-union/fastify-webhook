### 项目概述

`@kne/fastify-webhook` 是基于 Fastify 的全量 Webhook 服务插件，同时提供出站投递（向客户端点发送消息）与入站接收（接收第三方回调）能力。业务系统只需调用一次发送接口，插件负责路由、签名、重试、限流、日志与客户自助管理。

插件以 `@kne/fastify-namespace` 组织模型、工具、服务与控制器，依赖 `fastify-sequelize` 建表，兼容 PostgreSQL、MySQL、SQLite。

**统计**：概览走 `POST {prefix}/stats/overview`，用 SQL 聚合窗口内消息与投递的**当前状态分布**（不是状态变更次数；`applicationId` / `endpointId` 可过滤）；单端点健康度走 `POST {prefix}/stats/endpoint`。无匹配端点的消息记为 `aborted`（区别于真实投递 `success`）。业务表兼容 **SQLite / PostgreSQL**（headers 窄写在 PG 用行锁、SQLite 用进程内串行）。投递统计按 `tenant_id + created_at` 走 `attempt` 的 `(tenant_id, created_at)` 部分索引；**所有唯一索引都带 `WHERE deleted_at IS NULL`**，软删记录不占键位（软删后可复用同一 `uid` / 幂等键）；`autoUpgrade: false` 的老库需自行建该索引并重建唯一索引。合规清除：`message/expunge*` 清载荷，`attempt/clear-response-body` 清响应体；运营订阅支持完整 CRUD / 轮换密钥 / headers。Sink 支持 `detail` 与窄写后完整回读；Polling 支持 `seek` 回退 offset；环境支持 `export` / `import` 快照（密钥不导出，导入时重新生成）。

**异步任务**：`recover-failed` / `replay-missing` / `import-openapi` **只用宿主已挂载的** `fastify.task`（optional peer **`@kne/fastify-task>=3`**，需 `append`；webhook **不会**内嵌 register task）。满足条件时 `append` 注册脚本目录 `libs/tasks/*` 并返回 `{ taskId, status:'pending', async:true }`（`targetType: webhook`）；无 task / 无 `append` / `append` 抛错 / `create` 失败时**回落同步**（不会 500），超过硬上限（500）报错。OpenAPI 导入：文档 ≤64KB 直接写入 `task.input.document`（重试、多实例都可用），更大才传进程内 `documentRef`（60 分钟 TTL，仅创建它的实例能取到）。

### 主要特性

- 可选租户作用域：租户键由 `options.getTenantId(request)` 自定义；不传时按全局作用域读写，租户之间严格隔离
- 出站投递：Application → Endpoint 扇出，支持事件类型与 Channels 二维过滤
- 可靠性：8 次指数退避重试、`Retry-After` 建议、Delivery Control 响应头、连续失败自动禁用端点
- 恢复手段：单条重放、失败批量恢复、缺失消息补发（可经宿主 task 异步化）
- 投递形态：HTTP、FIFO 严格顺序、Polling 拉取、Stream/Sinks 批量写入
- 安全：Standard Webhooks HMAC-SHA256 签名、密钥轮换多签名、时间戳容差、webhook-id 去重、私网地址拦截
- 扩展能力：沙箱变换脚本、应用/端点限流、Ingest 多 Provider 适配、运营 webhook、自定义域名、数据保留策略
- 客户端自助：App Portal magic link、白标、featureFlags、会话定向失效
- 开发者工具：事件目录、OpenAPI 导入、TypeScript 类型生成、MCP Events、Zapier 定义
- 概览 SQL 统计（当前状态分布）+ 子资源窄写（endpoint/sink headers、sink transformation）

### 安装

```bash
npm install @kne/fastify-webhook
# 大批量恢复/补发/导入建议宿主另行挂载：
# npm install @kne/fastify-task@^3
```

### 基础配置

```javascript
const fastify = require('fastify')();

fastify.register(require('@kne/fastify-sequelize'), {
  db: { dialect: 'sqlite', storage: ':memory:' }
});
// 可选：大批量运维任务（需 @kne/fastify-task>=3，webhook 只消费 fastify.task，不自注册）
// 注意 fastify-task 依赖 fastify-cron，必须先注册 cron
// fastify.register(require('fastify-cron'));
// fastify.register(require('@kne/fastify-task'));

fastify.register(require('@kne/fastify-webhook'), {
  name: 'webhook',
  prefix: '/api/v1/webhook',
  publicPrefix: '/api/v1/webhook',
  dbTableNamePrefix: 't_webhook_',
  region: 'default',
  // 租户键由宿主项目定义，返回空字符串表示全局数据
  getTenantId: request => request.tenantId || request.tenantUserInfo?.tenantId || '',
  // 管理接口鉴权钩子，read / write 分别配置
  getAuthenticate: type => (type === 'read' ? [fastify.authenticate] : [fastify.authenticate]),
  // 入站 webhook 业务处理器：(context, { message, rawBody }) => void
  onInbound: null
});
```

| 配置项                   | 类型     | 默认值                     | 说明                                                                                                              |
| ------------------------ | -------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `name`                   | string   | `webhook`                  | 插件注册到 `fastify[name]` 的命名空间名称                                                                         |
| `prefix`                 | string   | `/api/v1/webhook`          | 管理接口路径前缀                                                                                                  |
| `publicPrefix`           | string   | `/api/v1/webhook`          | 免鉴权公共接口前缀（入站、Ingest、Polling、Play）                                                                 |
| `dbTableNamePrefix`      | string   | `t_webhook_`               | Sequelize 表名前缀                                                                                                |
| `region`                 | string   | `default`                  | 默认数据驻留区域                                                                                                  |
| `getTenantId`            | function | 从 `request.tenantId` 读取 | 返回租户 ID，缺省返回空字符串表示全局；也可直接传 `tenantId` 常量                                                 |
| `autoUpgrade`            | boolean  | `false`                    | 为 `true` 时启动执行 `sequelize.sync({ alter: true })`；生产默认关闭，改表走迁移                                  |
| `getAuthenticate`        | function | 返回空数组                 | 按 `read` / `write` 返回 onRequest 钩子数组                                                                       |
| `onInbound`              | function | `null`                     | 入站消息业务处理器                                                                                                |
| `getOutboundAccessToken` | function | `null`                     | `async ({ resource, scope, endpoint }) => accessToken`；优先于自动探测的 `fastify.oidc`                           |
| `oidc`                   | object   | `null`                     | 显式传入的 oidc 命名空间；缺省用 `fastify.oidc.serviceClient.getServiceToken`                                     |
| `httpClient`             | object   | 未设置                     | 出站 HTTP 客户端；默认使用全局 `fetch`。测试可注入 `{ inject }` 或 `{ request }`，**不会**回退到 `fastify.inject` |
| `autoDisable`            | boolean  | `true`                     | 是否启用端点连续失败自动禁用                                                                                      |
| `allowPrivateUrl`        | boolean  | `false`                    | 是否允许投递到私网地址（SSRF 防护开关）                                                                           |
| `enableTransformations`  | boolean  | `true`                     | 是否启用沙箱变换脚本                                                                                              |
| `transformTimeout`       | number   | `1000`                     | 变换脚本执行超时（毫秒）                                                                                          |
| `timestampTolerance`     | number   | `300000`                   | 签名时间戳容差（毫秒）                                                                                            |
| `schedulerInterval`      | number   | `1000`                     | 调度器轮询间隔（毫秒）                                                                                            |
| `schedulerBatchSize`     | number   | `100`                      | 调度器每批处理的待投递记录数                                                                                      |
| `staleSendingTimeoutMs`  | number   | `300000`                   | 卡在 `sending` 超过此时长（默认 5 分钟）的 attempt 在下次 tick 回收为 `retrying`，避免崩溃/限流等待后永久卡住     |

### 租户作用域

所有实体都带 `tenantId` 字段，`''` 表示全局记录。宿主传入 tenantId 时，业务资源只读写该租户记录；不传时只读写全局记录。目录类资源（事件类型、自定义域名解析）采用租户优先、缺失回退全局的规则。

| 资源                                                | 租户传入时                    | 租户缺省时 |
| --------------------------------------------------- | ----------------------------- | ---------- |
| Application / Endpoint / Message / Attempt          | 仅当前租户                    | 仅全局     |
| Ingest / Stream / Polling / Portal / Transformation | 仅当前租户                    | 仅全局     |
| EventType                                           | 当前租户 + 全局，租户同名覆盖 | 仅全局     |
| CustomDomain.resolve                                | 当前租户优先，缺失回退全局    | 仅全局     |
| OperationalSubscription / MCP Events                | 当前租户 + 全局               | 仅全局     |

插件不校验租户是否存在，租户鉴权由宿主项目负责。公共入口（inbound / ingest / polling / portal magic link）从命中的端点、token 或会话记录中解析归属租户。

### 核心模型

| 实体                        | 说明                                                                  |
| --------------------------- | --------------------------------------------------------------------- |
| Environment                 | 完全隔离的环境，独立配置与数据                                        |
| Application                 | 消费者应用，通常用业务客户 ID 作为 `uid`                              |
| Endpoint                    | 接收 URL，归属 Application，可多个；支持 HTTP / FIFO / Polling / Sink |
| Message                     | 发出的消息，含事件类型、channels、payload                             |
| Attempt                     | 每次投递尝试记录，含响应状态、响应体与错误信息                        |
| Inbox                       | 入站消息去重记录                                                      |
| EventType                   | 事件目录条目，含 JSON Schema 与示例                                   |
| Channel                     | 事件订阅维度，与事件类型构成二维过滤                                  |
| Transformation              | 端点级 JavaScript 变换脚本                                            |
| IngestSource / IngestToken  | 外部 Provider 接收源与轮换 token                                      |
| Stream / Sink / StreamEvent | 批量写入流、目标适配器与事件                                          |
| PollingConsumer             | Polling 端点的 offset 与租约                                          |
| AppPortalSession            | magic link 会话与 featureFlags                                        |
| OperationalSubscription     | 运营事件订阅                                                          |
| CustomDomain                | 自定义域名与 TLS 状态                                                 |
| Idempotency                 | 12 小时幂等记录                                                       |

所有实体支持 `uid` 映射业务 ID，无需持久化插件内部 ID。

### 投递流程

1. 调用 `POST /message/create` 创建消息，可带 `Idempotency-Key` 头
2. 插件按 `applicationId` 查找该应用下所有 `active` 端点
3. 按事件类型与 channels 规则过滤出匹配端点
4. 为每个端点创建一条 `pending` 的 Attempt
5. 调度器先回收超时的 `sending`（`staleSendingTimeoutMs`），再按 `nextAttemptAt` 拉取待投递记录，经原子 `claimAttempt`（`pending`/`retrying` → `sending`）抢占后再执行变换并发出 HTTP；多实例下未抢到的跳过，避免重复投递（默认附带 Standard Webhooks HMAC 签名）
6. 端点可配置 `options.outboundAuth.type = 'kne-oidc'`：投递前通过 `fastify.oidc.serviceClient.getServiceToken`（或插件选项 `getOutboundAccessToken`）取得 access_token，**大小写不敏感覆盖**已有 Authorization 头后写入 `Authorization: Bearer …`，与 HMAC 并存；`resource` 为必填 audience。落库的 `attempt.requestHeaders` 会对 Authorization 等鉴权头脱敏（`Bearer ***`），明文仅用于当次出站
7. 30 秒内返回 2xx 视为成功；否则按重试计划安排下次尝试
8. 重试耗尽后消息标记 `failed`，并触发运营 webhook `message.attempt.exhausted`

### 重试计划

| 次数 | 延迟    |
| ---- | ------- |
| 1    | 立即    |
| 2    | 5 秒    |
| 3    | 5 分钟  |
| 4    | 30 分钟 |
| 5    | 2 小时  |
| 6    | 5 小时  |
| 7    | 10 小时 |
| 8    | 10 小时 |

端点可通过 `Retry-After` 响应头建议下次重试时间（上限 7 天）。响应头 `webhook-delivery: abort-message` 立即终止该消息重试，`webhook-delivery: disable` 禁用端点。

### 签名规范

出站请求携带标准请求头：

| 请求头              | 说明                                          |
| ------------------- | --------------------------------------------- |
| `webhook-id`        | 每次投递的唯一 ID                             |
| `webhook-timestamp` | Unix 秒时间戳                                 |
| `webhook-signature` | `v1,<base64>`，密钥轮换期可有多个空格分隔签名 |

签名内容：`HMAC-SHA256(解码后的密钥字节, "${id}.${timestamp}.${原始请求体}")`。密钥格式为 `whsec_<base64>`，签名时使用 base64 解码后的字节。验签必须使用未经解析的原始请求体。

### 使用示例

```javascript
// 创建应用与端点
const app = await fastify.webhook.services.application.create({ tenantId: 'tenant_1' }, { name: 'Acme', uid: 'cus_123' });
await fastify.webhook.services.endpoint.create({ tenantId: 'tenant_1' }, { applicationId: String(app.id), name: '主端点', url: 'https://acme.com/hooks', eventTypes: ['invoice.paid'] });

// 投递到 kne 资源服务：HMAC + OIDC client_credentials Bearer
await fastify.webhook.services.endpoint.create(
  { tenantId: 'tenant_1' },
  {
    applicationId: String(app.id),
    name: 'kne子应用',
    url: 'https://b.example.com/api/hooks',
    options: {
      outboundAuth: {
        type: 'kne-oidc',
        resource: 'https://b.example.com/api',
        scope: 'api'
      }
    }
  }
);

// 发送消息（含幂等）
await fastify.webhook.services.message.create({ tenantId: 'tenant_1' }, { applicationId: String(app.id), type: 'invoice.paid', payload: { id: 'inv_1' } }, { idempotencyKey: 'idem_xxx' });

// 非租户项目：传入空上下文即读写全局记录
await fastify.webhook.services.application.create({}, { name: '全局应用', uid: 'global_cus' });

// 事件目录：租户记录优先，缺失回退全局
await fastify.webhook.services.eventType.copyToTenant({ tenantId: 'tenant_1' }, { id: globalEventId });

// 生成客户自助入口
const portal = await fastify.webhook.authentication.appPortalAccess('cus_123', {});
```

### 安全提示

- 出站 URL 默认禁止私网地址（创建端点、运营订阅、**每次投递前含变换改写后的 URL** 均校验）；确需内网投递时设置 `allowPrivateUrl: true`
- 入站验签必须读取原始请求体，JSON 解析后重新序列化会破坏签名
- 投递语义为 at-least-once，消费端应使用 `webhook-id` 做幂等去重
- kne-oidc 出站依赖宿主已配置的 serviceClient（或自备 `getOutboundAccessToken`）；对端须用 `fastify.oidc.verifier.verifyAccessToken` 校验 audience / scope
- 租户身份由宿主鉴权后通过 `getTenantId` 注入，插件不校验租户合法性
- 变换脚本运行在 `vm` 隔离沙箱，禁止访问 `require`、网络与文件系统
