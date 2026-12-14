'use strict';

const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const r = buildAuthenticate(options, 'read');
  const w = buildAuthenticate(options, 'write');
  const publicPrefix = options.publicPrefix || '/api/v1/webhook';

  // 原始请求体捕获：验签必须使用未经解析的 body。
  // 在 preParsing 阶段拦截流，保存原始字节后再交回给 fastify 解析。
  fastify.addHook('preParsing', async (request, reply, payload) => {
    const pathname = request.url.split('?')[0];
    if (pathname.includes('/webhook/invoke/') || pathname.includes('/ingest/') || pathname.includes('/play/in/')) {
      const chunks = [];
      for await (const chunk of payload) {
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      request.rawBody = raw;
      const { Readable } = require('node:stream');
      return Readable.from([raw]);
    }
    return payload;
  });

  /** Inbound 接收端点 */
  fastify.post(
    `${publicPrefix}/webhook/invoke/:pathToken`,
    {
      schema: {
        'x-mcp-deny': true,
        tags: ['Webhook-公共入口'],
        summary: '接收入站 Webhook',
        description: '外部系统回调入口，验证 Standard Webhooks 签名、按 webhook-id 去重后交给业务 handler'
      }
    },
    async (request, reply) => services.inbound.receive(request, reply, request.params.pathToken)
  );

  /** Inbox 记录查询 */
  fastify.get(
    `${options.prefix}/inbox/list`,
    {
      onRequest: r,
      schema: {
        'x-mcp-deny': true,
        tags: ['Webhook-入站'],
        summary: '入站记录列表',
        description: '查询入站 webhook 的接收记录',
        querystring: { type: 'object', properties: { status: { type: 'string' }, currentPage: { type: 'number' }, perPage: { type: 'number' } } }
      }
    },
    async request => services.inbound.listInbox(auth(request), request.query)
  );
};
