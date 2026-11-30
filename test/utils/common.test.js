'use strict';

const { expect } = require('chai');
const {
  nextRetryDelay,
  MAX_RETRY_COUNT,
  parseRetryAfter,
  parseDeliveryControl,
  isSuccessStatus,
  isPrivateUrl,
  endpointMatches,
  channelsIntersect,
  nextThrottleTime
} = require('../../libs/utils/common');
const { RETRY_SCHEDULE } = require('../../libs/constants');

describe('通用工具', () => {
  it('重试计划时间点正确', () => {
    expect(RETRY_SCHEDULE).to.deep.equal([0, 5000, 300000, 1800000, 7200000, 18000000, 36000000, 36000000]);
    expect(MAX_RETRY_COUNT).to.equal(8);
    expect(nextRetryDelay(0)).to.equal(0);
    expect(nextRetryDelay(1)).to.equal(5000);
    expect(nextRetryDelay(7)).to.equal(36000000);
    expect(nextRetryDelay(99)).to.equal(36000000);
  });

  it('解析 Retry-After（秒数）', () => {
    expect(parseRetryAfter('10')).to.equal(10000);
  });

  it('解析 Retry-After（日期）', () => {
    const future = new Date(Date.now() + 60000).toUTCString();
    const result = parseRetryAfter(future);
    expect(result).to.be.greaterThan(0);
    expect(result).to.be.lessThan(120000);
  });

  it('Retry-After 上限 7 天', () => {
    expect(parseRetryAfter('999999999')).to.equal(7 * 24 * 60 * 60 * 1000);
  });

  it('非法 Retry-After 返回 null', () => {
    expect(parseRetryAfter('not-a-date')).to.equal(null);
  });

  it('Delivery Control 响应头解析', () => {
    expect(parseDeliveryControl({ 'Webhook-Delivery': 'abort-message' })).to.equal('abort-message');
    expect(parseDeliveryControl({ 'webhook-delivery': 'disable' })).to.equal('disable');
    expect(parseDeliveryControl({})).to.equal(null);
  });

  it('仅 2xx 算成功', () => {
    expect(isSuccessStatus(200)).to.equal(true);
    expect(isSuccessStatus(204)).to.equal(true);
    expect(isSuccessStatus(302)).to.equal(false);
    expect(isSuccessStatus(500)).to.equal(false);
  });

  it('SSRF 私网地址识别', () => {
    expect(isPrivateUrl('http://localhost:8080')).to.equal(true);
    expect(isPrivateUrl('http://127.0.0.1')).to.equal(true);
    expect(isPrivateUrl('http://10.0.0.1')).to.equal(true);
    expect(isPrivateUrl('http://192.168.1.1')).to.equal(true);
    expect(isPrivateUrl('http://169.254.169.254/latest/meta-data')).to.equal(true);
    expect(isPrivateUrl('https://example.com/hook')).to.equal(false);
  });

  it('Channels 三条规则', () => {
    expect(channelsIntersect(['a'], ['a', 'b'])).to.equal(true);
    expect(channelsIntersect(['c'], ['a', 'b'])).to.equal(false);
    expect(channelsIntersect(['a'], [])).to.equal(false);
  });

  it('端点匹配消息：事件类型过滤', () => {
    const endpoint = { eventTypes: ['user.signup'], channels: [] };
    expect(endpointMatches(endpoint, { type: 'user.signup' })).to.equal(true);
    expect(endpointMatches(endpoint, { type: 'user.login' })).to.equal(false);
  });

  it('端点匹配消息：无过滤接收全部', () => {
    const endpoint = { eventTypes: [], channels: [] };
    expect(endpointMatches(endpoint, { type: 'anything', channels: ['x'] })).to.equal(true);
  });

  it('端点匹配消息：端点有 channels 消息无 channels 不投递', () => {
    const endpoint = { eventTypes: [], channels: ['a'] };
    expect(endpointMatches(endpoint, { type: 'x', channels: [] })).to.equal(false);
    expect(endpointMatches(endpoint, { type: 'x', channels: ['a'] })).to.equal(true);
  });

  it('限流计算', () => {
    expect(nextThrottleTime(10, 5)).to.equal(0);
    expect(nextThrottleTime(10, 10)).to.be.greaterThan(0);
    expect(nextThrottleTime(0, 100)).to.equal(0);
  });
});
