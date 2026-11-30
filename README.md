# fastify-webhook

### 描述

Fastify Webhook 引擎：应用/端点/消息/投递/重试/Ingest/Stream/Polling/Portal/Play 调试器的全量实现

### 关键词

fastify, webhook, standard-webhooks

### 安装

```shell
npm i --save @kne/fastify-webhook
```

### 概述

#### 项目概述

`@kne/fastify-webhook` 是基于 Fastify 的全量 Webhook 服务插件，同时提供出站投递（向客户端点发送消息）与入站接收（接收第三方回调）能力。业务系统只需调用一次发送接口，插件负责路由、签名、重试、限流、日志与客户自助管理。

插件以 `@kne/fastify-namespace` 组织模型、工具、服务与控制器，依赖 `fastify-sequelize` 建表，兼容 PostgreSQL、MySQL、SQLite。

**统计**：概览走 `POST {prefix}/stats/overview`，用 SQL 聚合窗口内消息与投递的**当前状态分布**（不是状态变更次数；`applicationId` / `endpointId` 可过滤）；单端点健康度走 `POST {prefix}/stats/endpoint`。无匹配端点的消息记为 `aborted`（区别于真实投递 `success`）。业务表兼容 **SQLite / PostgreSQL**（headers 窄写在 PG 用行锁、SQLite 用进程内串行）。投递统计按 `tenant_id + created_at` 走 `attempt` 的 `(tenant_id, created_at)` 部分索引；**所有唯一索引都带 `WHERE deleted_at IS NULL`**，软删记录不占键位（软删后可复用同一 `uid` / 幂等键）；`autoUpgrade: false` 的老库需自行建该索引并重建唯一索引。合规清除：`message/expunge*` 清载荷，`attempt/clear-response-body` 清响应体；运营订阅支持完整 CRUD / 轮换密钥 / headers。Sink 支持 `detail` 与窄写后完整回读；Polling 支持 `seek` 回退 offset；环境支持 `export` / `import` 快照（密钥不导出，导入时重新生成）。

**异步任务**：`recover-failed` / `replay-missing` / `import-openapi` **只用宿主已挂载的** `fastify.task`（optional peer **`@kne/fastify-task>=3`**，需 `append`；webhook **不会**内嵌 register task）。满足条件时 `append` 注册脚本目录 `libs/tasks/*` 并返回 `{ taskId, status:'pending', async:true }`（`targetType: webhook`）；无 task / 无 `append` / `append` 抛错 / `create` 失败时**回落同步**（不会 500），超过硬上限（500）报错。OpenAPI 导入：文档 ≤64KB 直接写入 `task.input.document`（重试、多实例都可用），更大才传进程内 `documentRef`（60 分钟 TTL，仅创建它的实例能取到）。

#### 主要特性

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

#### 安装

```bash
npm install @kne/fastify-webhook
# 大批量恢复/补发/导入建议宿主另行挂载：
# npm install @kne/fastify-task@^3
```

#### 基础配置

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

#### 租户作用域

所有实体都带 `tenantId` 字段，`''` 表示全局记录。宿主传入 tenantId 时，业务资源只读写该租户记录；不传时只读写全局记录。目录类资源（事件类型、自定义域名解析）采用租户优先、缺失回退全局的规则。

| 资源                                                | 租户传入时                    | 租户缺省时 |
| --------------------------------------------------- | ----------------------------- | ---------- |
| Application / Endpoint / Message / Attempt          | 仅当前租户                    | 仅全局     |
| Ingest / Stream / Polling / Portal / Transformation | 仅当前租户                    | 仅全局     |
| EventType                                           | 当前租户 + 全局，租户同名覆盖 | 仅全局     |
| CustomDomain.resolve                                | 当前租户优先，缺失回退全局    | 仅全局     |
| OperationalSubscription / MCP Events                | 当前租户 + 全局               | 仅全局     |

插件不校验租户是否存在，租户鉴权由宿主项目负责。公共入口（inbound / ingest / polling / portal magic link）从命中的端点、token 或会话记录中解析归属租户。

#### 核心模型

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

#### 投递流程

1. 调用 `POST /message/create` 创建消息，可带 `Idempotency-Key` 头
2. 插件按 `applicationId` 查找该应用下所有 `active` 端点
3. 按事件类型与 channels 规则过滤出匹配端点
4. 为每个端点创建一条 `pending` 的 Attempt
5. 调度器先回收超时的 `sending`（`staleSendingTimeoutMs`），再按 `nextAttemptAt` 拉取待投递记录，经原子 `claimAttempt`（`pending`/`retrying` → `sending`）抢占后再执行变换并发出 HTTP；多实例下未抢到的跳过，避免重复投递（默认附带 Standard Webhooks HMAC 签名）
6. 端点可配置 `options.outboundAuth.type = 'kne-oidc'`：投递前通过 `fastify.oidc.serviceClient.getServiceToken`（或插件选项 `getOutboundAccessToken`）取得 access_token，**大小写不敏感覆盖**已有 Authorization 头后写入 `Authorization: Bearer …`，与 HMAC 并存；`resource` 为必填 audience。落库的 `attempt.requestHeaders` 会对 Authorization 等鉴权头脱敏（`Bearer ***`），明文仅用于当次出站
7. 30 秒内返回 2xx 视为成功；否则按重试计划安排下次尝试
8. 重试耗尽后消息标记 `failed`，并触发运营 webhook `message.attempt.exhausted`

#### 重试计划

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

#### 签名规范

出站请求携带标准请求头：

| 请求头              | 说明                                          |
| ------------------- | --------------------------------------------- |
| `webhook-id`        | 每次投递的唯一 ID                             |
| `webhook-timestamp` | Unix 秒时间戳                                 |
| `webhook-signature` | `v1,<base64>`，密钥轮换期可有多个空格分隔签名 |

签名内容：`HMAC-SHA256(解码后的密钥字节, "${id}.${timestamp}.${原始请求体}")`。密钥格式为 `whsec_<base64>`，签名时使用 base64 解码后的字节。验签必须使用未经解析的原始请求体。

#### 使用示例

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

#### 安全提示

- 出站 URL 默认禁止私网地址（创建端点、运营订阅、**每次投递前含变换改写后的 URL** 均校验）；确需内网投递时设置 `allowPrivateUrl: true`
- 入站验签必须读取原始请求体，JSON 解析后重新序列化会破坏签名
- 投递语义为 at-least-once，消费端应使用 `webhook-id` 做幂等去重
- kne-oidc 出站依赖宿主已配置的 serviceClient（或自备 `getOutboundAccessToken`）；对端须用 `fastify.oidc.verifier.verifyAccessToken` 校验 audience / scope
- 租户身份由宿主鉴权后通过 `getTenantId` 注入，插件不校验租户合法性
- 变换脚本运行在 `vm` 隔离沙箱，禁止访问 `require`、网络与文件系统


### 示例

### API

#### HTTP 接口 (API)

管理接口基础路径：`/api/v1/webhook`（由 `options.prefix` 配置）。公共接口基础路径：`/api/v1/webhook`（由 `options.publicPrefix` 配置，免管理鉴权）。

管理接口按 `read` / `write` 两类鉴权，由 `options.getAuthenticate` 返回的 onRequest 钩子控制；租户 ID 由 `options.getTenantId(request)` 注入，缺省为空字符串表示全局作用域。所有列表接口返回 `{ pageData, totalCount }`。

##### 应用管理

| 方法 | 路径                  | 说明                                                                                               | 主要参数                                                                                             |
| ---- | --------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| POST | `/application/create` | 创建应用，可用 `uid` 映射业务客户 ID；`environmentId` 必须是当前租户下的环境，否则报「环境不存在」 | `name`（必填）、`uid`、`description`、`throttleRate`、`region`、`environmentId`、`metadata`          |
| POST | `/application/save`   | 更新应用配置，仅白名单字段生效；变更 `environmentId` 时同样校验环境归属                            | `id`（必填）、`name`、`description`、`throttleRate`、`status`、`region`、`environmentId`、`metadata` |
| POST | `/application/remove` | 删除应用及其下所有端点                                                                             | `id`（必填）                                                                                         |
| GET  | `/application/list`   | 分页查询应用                                                                                       | `name`、`uid`、`status`、`environmentId`、`region`、`currentPage`、`perPage`                         |
| GET  | `/application/detail` | 按 ID 或 `uid` 查询应用                                                                            | `id`、`uid`                                                                                          |

##### 端点管理

| 方法 | 路径                      | 说明                                            | 主要参数                                                                                                                                                                                              |
| ---- | ------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST | `/endpoint/create`        | 创建端点，自动生成签名密钥（仅创建时明文返回）  | `applicationId`、`name`、`url`（必填）、`eventTypes`、`channels`、`kind`、`direction`、`headers`、`throttleRate`、`options`（可含 `outboundAuth: { type: 'kne-oidc', resource, scope }`）、`metadata` |
| POST | `/endpoint/save`          | 更新端点配置                                    | `id`（必填）、上述可编辑字段                                                                                                                                                                          |
| POST | `/endpoint/headers/save`  | 仅更新 headers（默认 merge，可 `mode=replace`） | `id`、`headers`（必填）、`mode`                                                                                                                                                                       |
| POST | `/endpoint/remove`        | 删除端点及其变换脚本与 Polling 凭证             | `id`（必填）                                                                                                                                                                                          |
| POST | `/endpoint/set-status`    | 启用 / 禁用 / 暂停端点，启用时重置失败统计      | `id`、`status`、`reason`                                                                                                                                                                              |
| POST | `/endpoint/rotate-secret` | 轮换签名密钥，返回新明文密钥（仅此一次）        | `id`（必填）                                                                                                                                                                                          |
| GET  | `/endpoint/list`          | 分页查询端点                                    | `applicationId`、`status`、`kind`、`direction`、`currentPage`、`perPage`                                                                                                                              |
| GET  | `/endpoint/detail`        | 按 ID 或 `uid` 查询端点                         | `id`、`uid`                                                                                                                                                                                           |
| POST | `/endpoint/test`          | 向指定端点发送测试事件                          | `applicationId`、`eventType`、`payload`                                                                                                                                                               |

##### 消息管理

| 方法 | 路径                              | 说明                                                                | 主要参数                                                                                                                         |
| ---- | --------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| POST | `/message/create`                 | 创建消息并按事件类型 / channels 扇出；支持 `Idempotency-Key` 请求头 | `applicationId`（必填）、`type`（必填）、`uid`、`eventId`、`channels`、`payload`、`payloadRetentionPeriod`、`region`、`metadata` |
| POST | `/message/create-batch`           | 批量创建消息                                                        | `messages`（数组，必填）                                                                                                         |
| GET  | `/message/list`                   | 分页查询消息                                                        | `applicationId`、`type`、`status`、`eventId`、`startTime`、`endTime`、`currentPage`、`perPage`                                   |
| GET  | `/message/detail`                 | 按 ID / `uid` / `eventId` 查询消息                                  | `id`、`uid`、`eventId`                                                                                                           |
| POST | `/message/expunge`                | 合规清除单条消息的 `payload` / `rawBody`                            | `id`（必填）                                                                                                                     |
| POST | `/message/expunge-batch`          | 按消息 ID 列表批量清除载荷                                          | `ids`（数组，必填）                                                                                                              |
| POST | `/message/expunge-by-application` | 按应用清除载荷，可带时间窗                                          | `applicationId`（必填）、`startTime`、`endTime`                                                                                  |

##### 投递尝试

| 方法 | 路径                           | 说明                                                                                                     | 主要参数                                                      |
| ---- | ------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| GET  | `/attempt/list`                | 分页查询投递尝试记录                                                                                     | `messageId`、`endpointId`、`status`、`currentPage`、`perPage` |
| GET  | `/attempt/detail`              | 查询单次投递记录                                                                                         | `id`（必填）                                                  |
| POST | `/attempt/resend`              | 重放单条投递，沿用原 `webhook-id`                                                                        | `id`（必填）                                                  |
| POST | `/attempt/recover-failed`      | 按时间与应用批量恢复失败消息；宿主有 `fastify.task` 时返回 `{ taskId, async:true }`                      | `startTime`、`applicationId`                                  |
| POST | `/attempt/replay-missing`      | 补发从未投递到任何端点的消息（候选含 `success` / `aborted`；`aborted` 会先复位为 `pending`）；同上可异步 | `startTime`、`applicationId`                                  |
| POST | `/attempt/bulk-replay`         | 按消息 ID 精确补发；可选 `endpointId` 限定端点                                                           | `msgIds`（必填）、`endpointId`                                |
| POST | `/attempt/clear-response-body` | 合规清除投递 `responseBody` / `responseHeaders`                                                          | `ids` / `messageId` / `applicationId`+时间窗 之一             |

##### 事件类型与事件目录

| 方法 | 路径                         | 说明                                                                     | 主要参数                                                                |
| ---- | ---------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| POST | `/event-type/create`         | 创建事件类型及 Schema 与示例                                             | `name`、`description`、`schema`、`example`、`groupName`、`featureFlags` |
| POST | `/event-type/save`           | 更新事件类型定义                                                         | `id`（必填）及上述可编辑字段                                            |
| POST | `/event-type/remove`         | 删除事件类型                                                             | `id`（必填）                                                            |
| POST | `/event-type/copy`           | 把全局事件目录复制到当前租户作用域                                       | `id`（必填）                                                            |
| GET  | `/event-type/list`           | 分页查询事件类型                                                         | `name`、`currentPage`、`perPage`                                        |
| GET  | `/event-type/schema`         | 按名称获取单个事件 Schema                                                | `name`（必填）                                                          |
| GET  | `/event-type/catalog`        | 公开事件目录，按 featureFlags 过滤                                       | `featureFlags`                                                          |
| POST | `/event-type/import-openapi` | 从 OpenAPI 文档的 `webhooks` / `x-webhooks` 段导入；宿主有 task 时可异步 | `url` 或 `document`                                                     |
| POST | `/event-type/generate-sdk`   | 基于事件 Schema 生成 TypeScript 类型定义                                 | `eventTypes`                                                            |

##### 统计

| 方法 | 路径              | 说明                                                                                                                                                                 | 主要参数                                                      |
| ---- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| POST | `/stats/overview` | 概览：窗口内消息/投递的**当前状态分布**（SQL 聚合）+ 事件 top + 端点/应用计数 + attention；`applicationId` 对消息与投递均生效；`endpointId` 进一步限定投递与端点计数 | `startTime`、`endTime`、`applicationId`、`endpointId`         |
| POST | `/stats/endpoint` | 单端点健康度：复用 overview 的 attempt 聚合，返回 `successRatio` 等                                                                                                  | `endpointId`（必填）、`startTime`、`endTime`、`applicationId` |

##### Ingest

| 方法 | 路径                    | 说明                                       | 主要参数                                                                   |
| ---- | ----------------------- | ------------------------------------------ | -------------------------------------------------------------------------- |
| GET  | `/ingest/providers`     | 列出支持的 Provider 类型                   | 无                                                                         |
| POST | `/ingest/source/create` | 创建 Source，生成 `ingestUrl` 与初始 token | `name`（必填）、`type`（必填）、`config`、`destinations`、`transformation` |
| POST | `/ingest/source/save`   | 更新 Source 配置                           | `id`（必填）及上述可编辑字段                                               |
| POST | `/ingest/source/remove` | 删除 Source 及全部 token                   | `id`（必填）                                                               |
| GET  | `/ingest/source/list`   | 分页查询 Source                            | `name`、`type`、`currentPage`、`perPage`                                   |
| POST | `/ingest/token/rotate`  | 轮换 token，旧 token 保留 24 小时          | `sourceId`（必填）                                                         |
| POST | `/ingest/token/expire`  | 使指定版本 token 立即失效                  | `sourceId`、`version`                                                      |

##### Stream / Sink

| 方法 | 路径                                         | 说明                                                                                                            | 主要参数                                                                     |
| ---- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| POST | `/stream/create`                             | 创建事件流                                                                                                      | `name`、`uid`、`description`                                                 |
| POST | `/stream/save`                               | 更新 Stream 配置                                                                                                | `id` 及上述可编辑字段                                                        |
| POST | `/stream/remove`                             | 删除 Stream 及其 Sink 与事件                                                                                    | `id`（必填）                                                                 |
| GET  | `/stream/list`                               | 分页查询 Stream                                                                                                 | `currentPage`、`perPage`                                                     |
| POST | `/stream/:streamId/sink/create`              | 创建 Sink（S3 / SQS / Snowflake / BigQuery / RabbitMQ / Datadog / ClickHouse / EventBridge / Azure Blob / GCS） | `type`、`config`、`batchSize`、`maxWaitSecs`、`eventTypes`、`transformation` |
| POST | `/stream/:streamId/sink/save`                | 更新 Sink                                                                                                       | `id` 及上述可编辑字段                                                        |
| POST | `/stream/:streamId/sink/headers/save`        | 仅更新 `config.headers`（默认 merge）                                                                           | `id`、`headers`、`mode`                                                      |
| POST | `/stream/:streamId/sink/transformation/save` | 仅更新 `transformation`                                                                                         | `id`、`transformation`                                                       |
| POST | `/stream/:streamId/sink/remove`              | 删除 Sink                                                                                                       | `id`（必填）                                                                 |
| GET  | `/stream/:streamId/sink/list`                | 查询 Stream 下的 Sink（含完整 config / transformation）                                                         | 无                                                                           |
| GET  | `/stream/:streamId/sink/detail`              | 按 ID 查询 Sink（含完整 config / transformation）                                                               | `id`（必填）                                                                 |
| POST | `/stream/:streamId/events`                   | 批量写入事件并按 Sink 配置分发                                                                                  | `events`（数组）                                                             |

##### Polling

| 方法 | 路径                            | 说明                                                            | 主要参数                                                     |
| ---- | ------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------ |
| GET  | `/polling-endpoint/list`        | 分页查询 polling 端点（等价 `endpoint/list?kind=polling`）      | `name`、`applicationId`、`status`、`currentPage`、`perPage`  |
| POST | `/polling-endpoint/credentials` | 生成唯一拉取 URL 与 API Key（仅此一次明文）                     | `endpointId`（必填）                                         |
| GET  | `/polling/:token`               | consumer 拉取一批消息                                           | 请求头 `x-webhook-api-key`；查询 `consumerId`、`batchSize`   |
| POST | `/polling/:token/commit`        | 提交消费成功后的 offset（offset 为雪花 ID，须按字符串原样回传） | `consumerId`、`offset`（string）                             |
| POST | `/polling/:token/seek`          | 回退 offset；区间内已 ack 的 attempt 复位为 pending 以便重放    | `consumerId`、`offset`（string）；请求头 `x-webhook-api-key` |

##### App Portal

| 方法 | 路径                                    | 说明                               | 主要参数                                                         |
| ---- | --------------------------------------- | ---------------------------------- | ---------------------------------------------------------------- |
| POST | `/authentication/app-portal-access`     | 生成一次性 magic link              | `applicationId`、`featureFlags`、`sessionId`、`next`、`branding` |
| POST | `/authentication/app-portal-expire-all` | 按 `sessionId` 或应用批量失效会话  | `sessionId`、`applicationId`                                     |
| GET  | `/authentication/portal-session`        | 用 magic link token 换取会话上下文 | `token`                                                          |

##### 运营事件与变换

| 方法 | 路径                                 | 说明                                                                                    | 主要参数                                                   |
| ---- | ------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| POST | `/operational-webhook/subscribe`     | 订阅 `endpoint.disabled` 等运营事件；未传 `secret` 时自动生成并**在响应中明文返回一次** | `url`（必填）、`eventTypes`、`secret`、`headers`、`status` |
| GET  | `/operational-webhook/list`          | 查询当前作用域的订阅（含全局回退；密钥脱敏）                                            | 无                                                         |
| GET  | `/operational-webhook/detail`        | 按 ID 查询订阅（密钥脱敏）                                                              | `id`（必填）                                               |
| POST | `/operational-webhook/save`          | 更新 URL / 事件 / 状态 / headers                                                        | `id`（必填）、`url`、`eventTypes`、`status`、`headers`     |
| POST | `/operational-webhook/remove`        | 删除订阅                                                                                | `id`（必填）                                               |
| POST | `/operational-webhook/rotate-secret` | 轮换签名密钥，返回新明文（仅此一次）                                                    | `id`（必填）                                               |
| POST | `/operational-webhook/headers/save`  | 仅更新出站 headers（默认 merge，可 `mode=replace`）                                     | `id`、`headers`（必填）、`mode`                            |
| POST | `/transformation/save`               | 保存端点变换脚本                                                                        | `endpointId`、`code`、`enabled`、`variables`               |
| GET  | `/transformation/get`                | 按端点获取变换脚本                                                                      | `endpointId`                                               |
| POST | `/transformation/test`               | 用示例输入在沙箱中执行脚本                                                              | `endpointId`、`input`                                      |

##### 环境与运维

| 方法 | 路径                  | 说明                                                                                                                      | 主要参数                                            |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| POST | `/environment/create` | 创建隔离环境（写入当前租户）                                                                                              | `name`、`region`、`uid`、`settings`                 |
| GET  | `/environment/list`   | 查询当前租户下的环境                                                                                                      | 无                                                  |
| POST | `/environment/save`   | 更新当前租户下环境的名称 / 区域 / 外部 ID / settings                                                                      | `id`、`name`、`region`、`uid`、`settings`           |
| POST | `/environment/remove` | 硬删除当前租户下环境；有关联应用时拒绝                                                                                    | `id`                                                |
| POST | `/environment/export` | 导出环境快照（应用/端点/变换/channels；密钥占位）                                                                         | `id`（必填）                                        |
| POST | `/environment/import` | 导入快照；`create`/`upsert`；新建端点重发密钥；环境/应用/端点 `uid` 已被占用时自动追加后缀并在 `plan.*.remappedFrom` 标记 | `snapshot`、`mode`、`targetEnvironmentId`、`dryRun` |
| POST | `/scheduler/tick`     | 手动触发一次到期重试调度（含回收超时 `sending`）                                                                          | 无                                                  |
| POST | `/retention/cleanup`  | 清理过期 payload、幂等键与会话                                                                                            | 无                                                  |

##### 自定义域名

| 方法 | 路径                    | 说明                                                  | 主要参数                                      |
| ---- | ----------------------- | ----------------------------------------------------- | --------------------------------------------- |
| POST | `/custom-domain/create` | 为 ingest / portal / catalog / polling / mcp 配置域名 | `service`、`domain`、`region`                 |
| POST | `/custom-domain/verify` | 验证 CNAME 并签发 TLS 证书                            | `id`（必填）                                  |
| GET  | `/custom-domain/list`   | 分页查询域名                                          | `service`、`status`、`currentPage`、`perPage` |
| POST | `/custom-domain/remove` | 删除域名配置                                          | `id`（必填）                                  |

##### 调试器

| 方法   | 路径                   | 说明                                       | 主要参数                                                                     |
| ------ | ---------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| POST   | `/play/token/generate` | 生成调试 URL token                         | 无                                                                           |
| POST   | `/play/configure`      | 设置强制状态码、随机失败率、回显与签名密钥 | `token`、`forceStatusCode`、`randomFailureRate`、`echoBody`、`signingSecret` |
| ALL    | `/play/in/:token`      | 接收任意请求，按配置返回并记录历史         | 任意方法、任意 body                                                          |
| GET    | `/play/history/:token` | 分页查询接收到的请求历史                   | `iterator`、`limit`                                                          |
| DELETE | `/play/history/:token` | 清空请求历史                               | 无                                                                           |

##### 入站与集成

| 方法 | 路径                         | 说明                                           | 主要参数                                                                    |
| ---- | ---------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------- |
| POST | `/webhook/invoke/:pathToken` | 接收入站 Webhook：验签、去重后交给 `onInbound` | 请求头 `webhook-id` / `webhook-timestamp` / `webhook-signature`；原始请求体 |
| GET  | `/inbox/list`                | 查询入站接收记录                               | `status`、`type`、`currentPage`、`perPage`                                  |
| POST | `/mcp/events`                | 以标准签名向 AI Agent 订阅者推送事件           | `applicationId`、`eventType`、`payload`                                     |
| GET  | `/mcp/skills`                | 基于事件目录生成 Agent Skills 描述             | 无                                                                          |
| GET  | `/zapier/definition`         | 基于事件 Schema 生成 Zapier 集成定义           | 无                                                                          |

#### 请求与响应约定

| 项         | 说明                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 请求体格式 | `application/json`，验签接口必须使用原始请求体                                                                                                                                                             |
| 幂等键     | 请求头 `Idempotency-Key`，12 小时内相同键与内容返回同一结果；同键不同内容返回 `409`；并发同键只真正建一条消息，后到请求等待先到请求落库（最长 `idempotencyInflightWaitMs`），超时返回 `409` 而不是重复投递 |
| 成功响应   | `{ code: 0, msg, data }` 形式，列表 `data` 含 `pageData` 与 `totalCount`                                                                                                                                   |
| 错误状态码 | 资源不存在 `404`、已存在/冲突 `409`、参数缺失或非法 `400`、签名或会话无效 `401`、未识别异常才 `500`；`500` 只返回通用文案，细节进日志                                                                      |
| 限流       | 端点 `throttleRate` 超出窗口容量时把投递顺延（`retryCount` 不变、`nextAttemptAt` 后移），不阻塞调度；应用级 `throttleRate` 按应用共享窗口，多端点不会放大吞吐                                              |
| 时间筛选   | 列表的 `startTime` / `endTime` 一律按记录创建时间过滤，未投递记录同样可见                                                                                                                                  |
| 鉴权       | 管理接口由 `getAuthenticate` 决定；公共接口免管理鉴权，但校验各自 token / 签名                                                                                                                             |
| 租户       | 由 `getTenantId(request)` 注入，空字符串为全局；业务资源严格按作用域过滤，目录类资源租户优先回退全局                                                                                                       |

#### 程序化 API

通过 `fastify[options.name]` 访问，默认 `fastify.webhook`。

##### application

| 方法     | 参数                  | 返回值                     | 说明           |
| -------- | --------------------- | -------------------------- | -------------- |
| `create` | `(auth, data)`        | 应用对象                   | 创建应用       |
| `save`   | `(auth, data)`        | 应用对象                   | 更新应用       |
| `remove` | `(auth, { id })`      | 空对象                     | 删除应用及端点 |
| `list`   | `(auth, params)`      | `{ pageData, totalCount }` | 分页查询       |
| `detail` | `(auth, { id, uid })` | 应用对象                   | 查询详情       |

##### endpoint

| 方法              | 参数                                       | 返回值                 | 说明                                         |
| ----------------- | ------------------------------------------ | ---------------------- | -------------------------------------------- |
| `create`          | `(auth, data)`                             | 端点对象（含明文密钥） | 创建端点                                     |
| `save` / `remove` | `(auth, data)`                             | 端点对象 / 空对象      | 更新 / 删除                                  |
| `setStatus`       | `(auth, { id, status, reason })`           | 端点对象               | 设置状态                                     |
| `rotateSecret`    | `(auth, { id })`                           | `{ secret }`           | 轮换密钥                                     |
| `findMatching`    | `(tenantId, applicationId, message)`       | 端点数组               | 按事件类型与 channels 过滤                   |
| `recordFailure`   | `(tenantId, endpointId, environment)`      | boolean                | 记录失败，返回是否触发自动禁用               |
| `resetFailure`    | `(tenantId, endpointId)` 或 `(endpointId)` | void                   | 成功投递后重置失败计数；旧签名按端点 ID 查找 |

##### eventType

| 方法                              | 参数                             | 返回值                     | 说明                                   |
| --------------------------------- | -------------------------------- | -------------------------- | -------------------------------------- |
| `create` / `save` / `remove`      | `(auth, data)`                   | 事件类型对象 / 空对象      | 租户作用域内维护                       |
| `list`                            | `(auth, params)`                 | `{ pageData, totalCount }` | 返回当前租户 + 全局记录                |
| `getCatalog`                      | `(auth, { lang, featureFlags })` | 数组                       | 租户同名覆盖全局，按 featureFlags 过滤 |
| `copyToTenant`                    | `(auth, { id })`                 | 事件类型对象               | 把全局事件目录复制到当前租户           |
| `importOpenApi` / `generateTypes` | `(auth, data)`                   | 导入结果 / TS 代码         | OpenAPI 导入与类型生成                 |

##### message / attempt

| 方法                    | 参数                                   | 返回值                      | 说明                                               |
| ----------------------- | -------------------------------------- | --------------------------- | -------------------------------------------------- |
| `message.create`        | `(auth, data, meta?)`                  | `{ id, status, endpoints }` | 发送消息并扇出                                     |
| `message.createBatch`   | `(auth, { messages })`                 | 批量结果                    | 批量发送                                           |
| `message.purgePayload`  | `(id)`                                 | void                        | 清除消息 payload                                   |
| `attempt.createPending` | `(tenantId, message, endpoint)`        | 记录对象                    | 创建待投递记录                                     |
| `attempt.resend`        | `(auth, { id })`                       | `{ id, status }`            | 重放单条                                           |
| `attempt.recoverFailed` | `(auth, { startTime, applicationId })` | `{ recovered, messages }`   | 批量恢复                                           |
| `attempt.replayMissing` | `(auth, { startTime, applicationId })` | `{ replayed, messages }`    | 补发未投递消息（含 `aborted`，先复位再建 attempt） |

##### 其他服务

| 服务           | 方法                                                          | 说明                                     |
| -------------- | ------------------------------------------------------------- | ---------------------------------------- |
| `delivery`     | `dispatch(tenantId, attemptId)`                               | 执行单次投递，返回结果与是否重试         |
| `scheduler`    | `tick()` / `start()` / `stop()`                               | 到期任务扫描与调度器生命周期             |
| `inbound`      | `receive(context, request)`                                   | 入站验签、去重与分发                     |
| `ingest`       | `receive(source, rawBody, headers)`                           | Provider 签名校验与消息转换              |
| `stream`       | `publish(streamId, events)`                                   | 写入 Stream 事件                         |
| `sink`         | `flush(sink)`                                                 | 按 Sink 配置批量写出                     |
| `polling`      | `pull()` / `commit()`                                         | Polling 拉取与 offset 提交               |
| `appPortal`    | `createAccess()` / `resolveSession()` / `expireAll()`         | magic link 生命周期                      |
| `operational`  | `emit(auth, event, payload)` / `subscribe()` / `list()`       | 运营事件通知                             |
| `transform`    | `run(code, input, variables)`                                 | 沙箱执行变换脚本                         |
| `retention`    | `cleanup()`                                                   | 过期数据清理                             |
| `customDomain` | `create()` / `verify()` / `list()` / `remove()` / `resolve()` | 域名管理；`resolve` 支持租户优先回退全局 |
| `play`         | `createStore()`                                               | 调试器内存存储                           |
| `mcp`          | `events()` / `skills()`                                       | Agent 事件与技能描述                     |

##### 工具函数

| 导出                    | 参数                                                        | 返回值                | 说明                     |
| ----------------------- | ----------------------------------------------------------- | --------------------- | ------------------------ |
| `utils.sign`            | `{ id, timestamp, rawBody, secret }`                        | `v1,<base64>`         | 生成签名头值             |
| `utils.verify`          | `{ rawBody, headers, secrets, tolerance, ignoreTimestamp }` | `{ id, timestamp }`   | 校验签名，失败抛错       |
| `utils.parseSignatures` | `(headerValue)`                                             | `[{ scheme, value }]` | 解析轮换期多签名         |
| `utils.decodeSecret`    | `(secret)`                                                  | Buffer                | 解码 `whsec_` 密钥       |
| `utils.isPrivateUrl`    | `(url)`                                                     | boolean               | SSRF 私网地址识别        |
| `utils.endpointMatches` | `(endpoint, message)`                                       | boolean               | 事件类型与 channels 匹配 |

##### 运行时选项（错误 / 幂等 / 限流）

| 选项                        | 默认值 | 说明                                                                                                             |
| --------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------- |
| `idempotencyInflightWaitMs` | `2000` | 并发同键请求等待先到请求落库的最长时间；超时返回 `409`，避免重复建消息                                           |
| `idempotencyStaleMs`        | 5 分钟 | 幂等占位超过该时长仍无结果（进程崩溃）时被接管，避免同键永久返回「处理中」                                       |
| `throttleStore`             | `null` | 多实例共享限流窗口，需实现 `{ consume(key, rate, windowMs) => 0 \| waitMs }`（如 Redis）；不传则用进程内滑动窗口 |
| `staleSendingTimeoutMs`     | 5 分钟 | `sending` 超过该时长视为卡死，回收为 `retrying`                                                                  |

##### 唯一索引与软删

业务表统一 `paranoid` 软删，**所有唯一索引都带 `WHERE deleted_at IS NULL`**（部分索引，SQLite / PostgreSQL 生效），因此软删记录不占用键位：同一个 `(tenant_id, uid)`、`(tenant_id, event_id)`、`(tenant_id, endpoint, key)` 在记录被软删后可以重新写入，不会撞唯一键。MySQL 不支持部分索引，`sequelize` 会丢弃 `where`，退化为整表唯一（与旧行为一致）。

`autoUpgrade: false` 的老库需要重建这些唯一索引，例如幂等表：

```sql
DROP INDEX IF EXISTS t_webhook_idempotency_tenant_id_endpoint_key;
CREATE UNIQUE INDEX t_webhook_idempotency_tenant_id_endpoint_key
  ON t_webhook_idempotency (tenant_id, endpoint, key)
  WHERE deleted_at IS NULL;
```

错误响应统一为 `{ statusCode, error, message }`：
`401` 签名/会话类、`404` 资源不存在、`409` 已存在或幂等冲突、`400` 参数缺失或非法；其余为 `500`，`500` 只返回通用文案，内部细节（SQL、下游地址、堆栈）只写日志。Sequelize 唯一键冲突归一化为 `409` 并给出字段名，不再返回 `500` 或裸 `Validation error`。
