'use strict';

const fp = require('fastify-plugin');
const { generateToken, getHeader } = require('../utils/common');
const { signHeaders, generateSecret } = require('../utils/signature');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { utils } = ctx;

  // Play token 配置存储在内存中（调试器为无状态工具，进程重启即失效）
  const stores = new Map();

  const generate = () => {
    const token = generateToken(16);
    stores.set(token, {
      forceStatusCode: null,
      randomFailureRate: 0,
      echoBody: true,
      signingSecret: null,
      history: []
    });
    return { token };
  };

  const getConfig = token => {
    if (!stores.has(token)) {
      stores.set(token, { forceStatusCode: null, randomFailureRate: 0, echoBody: true, signingSecret: null, history: [] });
    }
    return stores.get(token);
  };

  const configure = (token, config) => {
    const current = getConfig(token);
    ['forceStatusCode', 'randomFailureRate', 'echoBody', 'signingSecret'].forEach(key => {
      if (config[key] !== undefined) {
        current[key] = config[key];
      }
    });
    return { ...current, history: undefined };
  };

  /** 接收任意请求，返回可配置的状态码并记录历史 */
  const inbound = (token, request, reply) => {
    const config = getConfig(token);
    const rawBody = Buffer.isBuffer(request.rawBody) ? request.rawBody.toString('utf8') : String(request.rawBody || '');
    const statusCode = config.forceStatusCode || (Math.random() < config.randomFailureRate ? 500 : 200);
    const historyItem = {
      id: config.history.length ? config.history[0].id + 1 : 1,
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: rawBody,
      statusCode,
      timestamp: new Date().toISOString()
    };
    config.history.unshift(historyItem);
    if (config.history.length > 500) {
      config.history.length = 500;
    }
    const responseHeaders = config.signingSecret
      ? signHeaders({ id: `play_${historyItem.id}`, rawBody, secret: config.signingSecret })
      : {};
    reply.code(statusCode);
    return {
      status: statusCode,
      body: config.echoBody ? { body: rawBody, headers: request.headers } : undefined,
      headers: responseHeaders
    };
  };

  const history = (token, { iterator, limit = 50 } = {}) => {
    const config = getConfig(token);
    let items = config.history;
    if (iterator) {
      items = items.filter(item => item.id < Number(iterator));
    }
    return { data: items.slice(0, Number(limit)), nextIterator: items.length > Number(limit) ? items[Number(limit) - 1].id : null };
  };

  const clearHistory = token => {
    getConfig(token).history = [];
    return {};
  };

  fastify[options.name].services.play = { generate, getConfig, configure, inbound, history, clearHistory, generateSecret };
});
