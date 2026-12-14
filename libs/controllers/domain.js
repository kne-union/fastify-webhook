'use strict';

const { any, str, success, empty } = require('../schema/response');
const { auth: buildAuth, getAuthenticate: buildAuthenticate } = require('./_helper');

const TAG = 'Webhook-自定义域名';

module.exports = async (fastify, options) => {
  const { services } = fastify[options.name];
  const auth = request => buildAuth(options, request);
  const w = buildAuthenticate(options, 'write');
  const r = buildAuthenticate(options, 'read');

  fastify.post(
    `${options.prefix}/custom-domain/create`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '创建自定义域名',
        description: '为 ingest / portal / catalog / polling / mcp 服务配置自定义域名',
        body: { type: 'object', properties: { domain: str('域名'), service: { type: 'string', enum: ['ingest', 'portal', 'catalog', 'polling', 'mcp'] }, region: str('区域') }, required: ['domain', 'service'] },
        response: success('创建成功', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.customDomain.create(auth(request), request.body)
  );

  fastify.post(
    `${options.prefix}/custom-domain/verify`,
    {
      onRequest: w,
      schema: {
        'x-mcp-deny': true,
        tags: [TAG],
        summary: '验证自定义域名',
        description: '验证 CNAME 是否指向目标地址，验证通过后签发 TLS 证书',
        body: { type: 'object', properties: { id: any('ID') }, required: ['id'] },
        response: success('验证完成', { type: 'object', additionalProperties: true })
      }
    },
    async request => services.customDomain.verify(auth(request), request.body)
  );

  fastify.get(
    `${options.prefix}/custom-domain/list`,
    {
      onRequest: r,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '自定义域名列表', description: '分页查询自定义域名', querystring: { type: 'object', properties: { currentPage: { type: 'number' }, perPage: { type: 'number' } } } }
    },
    async request => services.customDomain.list(auth(request), request.query)
  );

  fastify.post(
    `${options.prefix}/custom-domain/remove`,
    {
      onRequest: w,
      schema: { 'x-mcp-deny': true, tags: [TAG], summary: '删除自定义域名', description: '删除域名配置', body: { type: 'object', properties: { id: any('ID') }, required: ['id'] }, response: empty() }
    },
    async request => services.customDomain.remove(auth(request), request.body)
  );
};
