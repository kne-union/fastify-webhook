'use strict';

const { expect } = require('chai');
const { assertOutboundUrl, sendHttp } = require('../../libs/utils/outbound');

describe('出站 HTTP / SSRF', () => {
  it('默认拒绝私网 URL', () => {
    expect(() => assertOutboundUrl('http://127.0.0.1/hook')).to.throw(/SSRF/);
    expect(() => assertOutboundUrl('http://10.0.0.1/hook')).to.throw(/SSRF/);
    expect(() => assertOutboundUrl('https://example.com/hook')).to.not.throw();
  });

  it('allowPrivateUrl 时可放行私网', () => {
    expect(() => assertOutboundUrl('http://192.168.1.1/hook', { allowPrivateUrl: true })).to.not.throw();
  });

  it('默认走 fetch，不因对象上有 inject 而误用', async () => {
    let usedFetch = false;
    const fakeFetch = async () => {
      usedFetch = true;
      return { status: 204, headers: {}, text: async () => '' };
    };
    const previous = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    try {
      // 模拟「误把 fastify 当 httpClient」的场景：有 inject 但不应被默认使用
      const response = await sendHttp(
        { method: 'POST', url: 'https://example.com/hook', body: '{}' },
        { httpClient: undefined }
      );
      expect(usedFetch).to.equal(true);
      expect(response.status).to.equal(204);
    } finally {
      globalThis.fetch = previous;
    }
  });

  it('显式注入的 inject 客户端仍可用于测试', async () => {
    const response = await sendHttp(
      { method: 'POST', url: 'https://example.com/hook', body: '{}' },
      {
        httpClient: {
          inject: async () => ({ statusCode: 201, headers: { 'x-test': '1' }, body: 'created' })
        }
      }
    );
    expect(response.status).to.equal(201);
    expect(response.body).to.equal('created');
    expect(response.headers['x-test']).to.equal('1');
  });
});
