'use strict';

/**
 * 签名验证测试向量与边界用例。
 * 测试向量为公开规范中的固定值，用于确认签名算法与实现完全兼容。
 */

const { expect } = require('chai');
const { sign, signHeaders, verify, decodeSecret, generateSecret } = require('../../libs/utils/signature');

const ID_HEADER = 'webhook-id';
const TIMESTAMP_HEADER = 'webhook-timestamp';
const SIGNATURE_HEADER = 'webhook-signature';

// 固定测试向量：密钥、消息 ID、时间戳、载荷与期望签名
const VECTOR = {
  secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
  id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
  timestamp: 1614265330,
  payload: '{"test": 2432232314}',
  signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='
};

const nowSec = () => Math.floor(Date.now() / 1000);

const buildHeaders = ({ id, timestamp, signature }) => ({
  [ID_HEADER]: id,
  [TIMESTAMP_HEADER]: String(timestamp),
  [SIGNATURE_HEADER]: signature
});

describe('签名固定测试向量', () => {
  it('sign 产出与规范一致的签名', () => {
    expect(
      sign({
        id: VECTOR.id,
        timestamp: VECTOR.timestamp,
        rawBody: VECTOR.payload,
        secret: VECTOR.secret
      })
    ).to.equal(VECTOR.signature);
  });

  it('带前缀与不带前缀的密钥产出相同签名', () => {
    const bare = VECTOR.secret.slice('whsec_'.length);
    expect(sign({ id: VECTOR.id, timestamp: VECTOR.timestamp, rawBody: VECTOR.payload, secret: bare })).to.equal(VECTOR.signature);
  });

  it('固定向量签名可被验证', () => {
    const result = verify({
      rawBody: VECTOR.payload,
      headers: buildHeaders(VECTOR),
      secrets: [VECTOR.secret],
      ignoreTimestamp: true
    });
    expect(result.id).to.equal(VECTOR.id);
    expect(result.timestamp).to.equal(VECTOR.timestamp);
  });

  it('空密钥被拒绝', () => {
    expect(() => decodeSecret('')).to.throw('密钥不能为空');
  });

  it('仅前缀的密钥被拒绝', () => {
    expect(() => decodeSecret('whsec_')).to.throw('密钥不能为空');
  });

  it('密钥解码后为非空字节', () => {
    expect(decodeSecret(VECTOR.secret).length).to.be.greaterThan(0);
  });
});

describe('签名验证边界用例', () => {
  const secret = generateSecret();
  const id = 'msg_boundary_test';
  const payload = '{"test": 2432232314}';

  const cases = [
    {
      name: '合法签名通过',
      build: () => ({ timestamp: nowSec(), signature: null })
    },
    {
      name: '缺少 id 被拒绝',
      build: () => ({ timestamp: nowSec(), signature: null, drop: ID_HEADER })
    },
    {
      name: '缺少 timestamp 被拒绝',
      build: () => ({ timestamp: nowSec(), signature: null, drop: TIMESTAMP_HEADER })
    },
    {
      name: '缺少 signature 被拒绝',
      build: () => ({ timestamp: nowSec(), signature: null, drop: SIGNATURE_HEADER })
    },
    {
      name: '无效签名被拒绝',
      build: () => ({ timestamp: nowSec(), signature: 'v1,invalid_signature_value' })
    },
    {
      name: '部分签名被拒绝',
      build: () => ({ timestamp: nowSec(), signature: 'v1,' })
    },
    {
      name: '过早时间戳被拒绝',
      build: () => ({ timestamp: nowSec() - 360, signature: null })
    },
    {
      name: '过晚时间戳被拒绝',
      build: () => ({ timestamp: nowSec() + 360, signature: null })
    },
    {
      name: '非法时间戳格式被拒绝',
      build: () => ({ timestamp: nowSec(), signature: null, overrideTimestamp: 'not-a-number' })
    },
    {
      name: '多签名含有效签名通过',
      build: () => {
        const ts = nowSec();
        const valid = sign({ id, timestamp: ts, rawBody: payload, secret });
        return {
          timestamp: ts,
          signature: `v1,invalid_signature_value v2,invalid_signature_value ${valid} v1,invalid_signature_value`
        };
      }
    },
    {
      name: '全部无效的多签名被拒绝',
      build: () => ({
        timestamp: nowSec(),
        signature: 'v1,invalid_signature_value v2,invalid_signature_value'
      })
    },
    {
      name: '未知 scheme 不影响有效签名',
      build: () => {
        const ts = nowSec();
        const valid = sign({ id, timestamp: ts, rawBody: payload, secret });
        return { timestamp: ts, signature: `v9,unknown ${valid}` };
      }
    }
  ];

  cases.forEach(({ name, build }) => {
    it(name, () => {
      const spec = build();
      const signature = spec.signature || sign({ id, timestamp: spec.timestamp, rawBody: payload, secret });
      const headers = buildHeaders({
        id,
        timestamp: spec.overrideTimestamp == null ? spec.timestamp : spec.overrideTimestamp,
        signature
      });
      if (spec.drop) {
        delete headers[spec.drop];
      }
      const action = () => verify({ rawBody: payload, headers, secrets: [secret] });
      const shouldFail = ['缺少', '无效签名', '部分签名', '过早', '过晚', '非法时间戳', '全部无效'].some(keyword => name.includes(keyword));
      if (shouldFail) {
        expect(action).to.throw();
      } else {
        expect(action()).to.include({ id });
      }
    });
  });

  describe('忽略时间戳容差', () => {
    it('过期时间戳在忽略容差时通过', () => {
      const ts = nowSec() - 3600;
      const headers = buildHeaders({
        id,
        timestamp: ts,
        signature: sign({ id, timestamp: ts, rawBody: payload, secret })
      });
      expect(verify({ rawBody: payload, headers, secrets: [secret], ignoreTimestamp: true }).id).to.equal(id);
    });

    it('未来时间戳在忽略容差时通过', () => {
      const ts = nowSec() + 3600;
      const headers = buildHeaders({
        id,
        timestamp: ts,
        signature: sign({ id, timestamp: ts, rawBody: payload, secret })
      });
      expect(verify({ rawBody: payload, headers, secrets: [secret], ignoreTimestamp: true }).id).to.equal(id);
    });

    it('当前时间戳在忽略容差时通过', () => {
      const ts = nowSec();
      const headers = signHeaders({ id, timestamp: ts, rawBody: payload, secret });
      expect(verify({ rawBody: payload, headers, secrets: [secret], ignoreTimestamp: true }).id).to.equal(id);
    });

    it('篡改时间戳导致签名不匹配仍然失败', () => {
      const ts = nowSec();
      const headers = buildHeaders({
        id,
        timestamp: ts,
        signature: sign({ id, timestamp: ts, rawBody: payload, secret })
      });
      headers[TIMESTAMP_HEADER] = '946684800';
      expect(() => verify({ rawBody: payload, headers, secrets: [secret], ignoreTimestamp: true })).to.throw('签名校验失败');
    });

    it('忽略容差不豁免非法时间戳格式', () => {
      const ts = nowSec();
      const headers = buildHeaders({
        id,
        timestamp: ts,
        signature: sign({ id, timestamp: ts, rawBody: payload, secret })
      });
      headers[TIMESTAMP_HEADER] = 'not-a-number';
      expect(() => verify({ rawBody: payload, headers, secrets: [secret], ignoreTimestamp: true })).to.throw('时间戳');
    });
  });
});
