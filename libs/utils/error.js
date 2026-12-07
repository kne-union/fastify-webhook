'use strict';

const http = require('node:http');

/**
 * 业务层大量裸 `throw new Error('xxx 不存在')`，默认会被 Fastify 当成 500。
 * 这里按语义归一化状态码，调用方才能区分 401 / 404 / 400 / 409 与真正的服务端错误。
 * 显式设置了 statusCode 的错误优先，不做二次推断。
 */
const ERROR_STATUS_RULES = [
  { statusCode: 401, pattern: /签名校验失败|签名验证失败|鉴权失败|未授权|会话无效|凭证无效|unauthorized/i },
  { statusCode: 404, pattern: /不存在|not found/i },
  { statusCode: 409, pattern: /已存在|重复|冲突|conflict|已用于/i },
  { statusCode: 400, pattern: /不能为空|缺少|无效|不支持|非法|必须|不允许|已过期|格式/i }
];

/** ORM 约束错误没有 statusCode，按错误类型直接归一化，避免并发写冲突变 500 */
const ORM_ERROR_STATUS = {
  SequelizeUniqueConstraintError: 409,
  SequelizeForeignKeyConstraintError: 400,
  SequelizeValidationError: 400
};

/** 并发写冲突给可读文案，别把 Sequelize 的 "Validation error" 原样吐给调用方 */
const ORM_ERROR_MESSAGE = {
  SequelizeUniqueConstraintError: '资源已存在（唯一键冲突）',
  SequelizeForeignKeyConstraintError: '关联资源不存在或仍在被引用',
  SequelizeValidationError: '数据校验失败'
};

/** Sequelize 的 fields 在 sqlite 下是数字下标的类数组，取出真正的字段名 */
const extractFields = fields => {
  if (!fields || typeof fields !== 'object') {
    return [];
  }
  if (Array.isArray(fields)) {
    return fields.filter(Boolean);
  }
  const keys = Object.keys(fields);
  const isIndexed = keys.length > 0 && keys.every(key => /^\d+$/.test(key));
  return (isIndexed ? Object.values(fields) : keys).filter(Boolean);
};

const withFields = (message, fields) => {
  const list = extractFields(fields);
  return list.length ? `${message}：${list.join(', ')}` : message;
};

const resolveErrorStatus = error => {
  const explicit = Number(error?.statusCode ?? error?.status);
  if (explicit >= 400 && explicit <= 599) {
    return explicit;
  }
  const ormStatus = ORM_ERROR_STATUS[error?.name];
  if (ormStatus) {
    return ormStatus;
  }
  const message = String(error?.message || '');
  const matched = ERROR_STATUS_RULES.find(rule => rule.pattern.test(message));
  return matched ? matched.statusCode : 500;
};

/**
 * 统一错误响应体。
 * 5xx 不回显内部信息（SQL 片段、堆栈、下游地址等），只留通用文案，细节进日志。
 */
const serializeError = (error, statusCode = resolveErrorStatus(error)) => {
  const body = {
    statusCode,
    error: http.STATUS_CODES[statusCode] || 'Error'
  };
  if (statusCode >= 500) {
    body.message = http.STATUS_CODES[500];
    return body;
  }
  const ormMessage = ORM_ERROR_MESSAGE[error?.name];
  if (ormMessage) {
    body.message = withFields(ormMessage, error?.fields);
  } else {
    body.message = String(error?.message || body.error);
  }
  if (error?.validation) {
    body.validation = error.validation;
  }
  if (error?.code && statusCode !== 400) {
    body.code = error.code;
  }
  return body;
};

/**
 * 判断请求是否落在 webhook 插件路由前缀下。
 * 插件经 fastify-plugin 提升封装后，setErrorHandler 会作用到宿主；
 * 非 webhook 请求必须交回上一层 handler，避免日志/归一化误挂到整站。
 */
const matchWebhookPath = (url, prefixes = []) => {
  const pathOnly = String(url || '').split('?')[0];
  return (Array.isArray(prefixes) ? prefixes : [prefixes])
    .filter(Boolean)
    .map(prefix => String(prefix).replace(/\/$/, '') || '/')
    .some(prefix => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`));
};

module.exports = {
  ERROR_STATUS_RULES,
  ORM_ERROR_STATUS,
  resolveErrorStatus,
  serializeError,
  matchWebhookPath
};
