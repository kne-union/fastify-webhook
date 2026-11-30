'use strict';

const { expect } = require('chai');
const {
  generateSecret,
  sign,
  signHeaders,
  verify,
  parseSignatures,
  decodeSecret,
  safeEqual
} = require('../../libs/utils/signature');

describe('Standard Webhooks 签名', () => {
  const secret = generateSecret();
  const rawBody = JSON.stringify({ type: 'user.signup', id: 'u_1' });
  const id = 'msg_abc123';
  const timestamp = Math.floor(Date.now() / 1000);

  it('生成并校验签名', () => {
    const headers = signHeaders({ id, timestamp, rawBody, secret });
    const result = verify({ rawBody, headers, secrets: [secret] });
    expect(result.id).to.equal(id);
    expect(result.timestamp).to.equal(timestamp);
  });

  it('返回正确格式的请求头', () => {
    const headers = signHeaders({ id, timestamp, rawBody, secret });
    expect(headers['webhook-id']).to.equal(id);
    expect(headers['webhook-timestamp']).to.equal(String(timestamp));
    expect(headers['webhook-signature']).to.match(/^v1,[A-Za-z0-9+/=]+$/);
  });

  it('拒绝错误签名', () => {
    const headers = signHeaders({ id, timestamp, rawBody, secret });
    expect(() => verify({ rawBody: '{"type":"tampered"}', headers, secrets: [secret] })).to.throw('签名校验失败');
  });

  it('支持密钥轮换期的多签名', () => {
    const oldSecret = generateSecret();
    const headers = signHeaders({ id, timestamp, rawBody, secret: oldSecret });
    const extra = sign({ id, timestamp, rawBody, secret });
    headers['webhook-signature'] = `${headers['webhook-signature']} ${extra}`;
    const result = verify({ rawBody, headers, secrets: [secret, oldSecret] });
    expect(result.id).to.equal(id);
  });

  it('拒绝过期时间戳', () => {
    const headers = signHeaders({ id, timestamp: timestamp - 600, rawBody, secret });
    expect(() => verify({ rawBody, headers, secrets: [secret] })).to.throw('容差');
  });

  it('拒绝缺少请求头', () => {
    expect(() => verify({ rawBody, headers: {}, secrets: [secret] })).to.throw('缺少');
  });

  it('密钥前缀被正确解码', () => {
    const key = decodeSecret(secret);
    expect(Buffer.isBuffer(key)).to.equal(true);
    expect(key.length).to.be.greaterThan(0);
  });

  it('解析多签名头', () => {
    const a = sign({ id, timestamp, rawBody, secret });
    const b = sign({ id, timestamp, rawBody, secret: generateSecret() });
    const parsed = parseSignatures(`${a} ${b}`);
    expect(parsed).to.have.length(2);
    expect(parsed[0].scheme).to.equal('v1');
  });

  it('常量时间比较', () => {
    expect(safeEqual('abc', 'abc')).to.equal(true);
    expect(safeEqual('abc', 'abd')).to.equal(false);
    expect(safeEqual('abc', 'abcd')).to.equal(false);
  });

  it('大小写不敏感的请求头', () => {
    const headers = signHeaders({ id, timestamp, rawBody, secret });
    const upper = {};
    Object.entries(headers).forEach(([key, value]) => {
      upper[key.toUpperCase()] = value;
    });
    expect(verify({ rawBody, headers: upper, secrets: [secret] }).id).to.equal(id);
  });
});
