'use strict';

const fp = require('fastify-plugin');
const { SINK_TYPES } = require('../constants');
const { createKeyedLock, withMergeLock } = require('../utils/merge-lock');

module.exports = fp(async (fastify, options) => {
  const ctx = fastify[options.name].context;
  const { models, utils, pageParams, tenantWhere, services, Op } = ctx;

  const createStream = async (authenticatePayload, data) => {
    const tenantId = utils.resolveTenantId(authenticatePayload);
    if (!data.name) {
      throw new Error('Stream 名称不能为空');
    }
    if (data.uid) {
      const exists = await models.stream.findOne({ where: tenantWhere(authenticatePayload, { uid: data.uid }) });
      if (exists) {
        return exists;
      }
    }
    return models.stream.create({ tenantId, name: data.name, uid: data.uid, description: data.description, status: 'active' });
  };

  const saveStream = async (authenticatePayload, data) => {
    const record = await models.stream.findOne({ where: tenantWhere(authenticatePayload, { id: data.id }) });
    if (!record) {
      throw new Error('Stream 不存在');
    }
    if (data.name !== undefined) record.name = data.name;
    if (data.description !== undefined) record.description = data.description;
    if (data.status !== undefined) record.status = data.status;
    await record.save();
    return record;
  };

  const removeStream = async (authenticatePayload, { id }) => {
    await models.sink.destroy({ where: tenantWhere(authenticatePayload, { streamId: id }) });
    await models.streamEvent.destroy({ where: tenantWhere(authenticatePayload, { streamId: id }) });
    await models.stream.destroy({ where: tenantWhere(authenticatePayload, { id }) });
    return {};
  };

  const listStreams = async (authenticatePayload, params = {}) => {
    const { offset, limit } = pageParams(params);
    const { count, rows } = await models.stream.findAndCountAll({
      where: tenantWhere(authenticatePayload),
      offset,
      limit,
      order: [['createdAt', 'DESC']]
    });
    return { pageData: rows, totalCount: count };
  };

  const createSink = async (authenticatePayload, streamId, data) => {
    if (!SINK_TYPES.includes(data.type)) {
      throw new Error(`不支持的 Sink 类型: ${data.type}`);
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    return models.sink.create({
      streamId,
      tenantId,
      type: data.type,
      uid: data.uid,
      config: data.config || {},
      batchSize: data.batchSize || 100,
      maxWaitSecs: data.maxWaitSecs || 5,
      eventTypes: data.eventTypes || [],
      metadata: data.metadata || {},
      transformation: data.transformation || null,
      status: 'active'
    });
  };

  const saveSink = async (authenticatePayload, data) => {
    const where = tenantWhere(authenticatePayload, { id: data.id });
    // 路径上的 streamId 必须参与定位，避免同租户内改到别的 stream 的 sink
    if (data.streamId != null && data.streamId !== '') {
      where.streamId = data.streamId;
    }
    const record = await models.sink.findOne({ where });
    if (!record) {
      throw new Error('Sink 不存在');
    }
    ['config', 'batchSize', 'maxWaitSecs', 'eventTypes', 'metadata', 'transformation', 'status'].forEach(key => {
      if (data[key] !== undefined) {
        record[key] = data[key];
      }
    });
    await record.save();
    return record;
  };

  const withSinkHeaderLock = createKeyedLock();

  /** 仅更新 sink.config.headers，默认 merge（PG 行锁 / SQLite 进程锁） */
  const saveSinkHeaders = async (authenticatePayload, { id, streamId, headers, mode = 'merge' } = {}) => {
    if (!id) {
      throw new Error('缺少 Sink ID');
    }
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
      throw new Error('headers 必须是对象');
    }
    const sequelize = fastify.sequelize.instance;
    return withMergeLock({
      sequelize,
      withProcessLock: runner => withSinkHeaderLock(id, runner),
      loadRecord: async queryOptions => {
        const where = tenantWhere(authenticatePayload, { id });
        if (streamId != null && streamId !== '') {
          where.streamId = streamId;
        }
        const record = await models.sink.findOne(Object.assign({ where }, queryOptions));
        if (!record) {
          throw new Error('Sink 不存在');
        }
        return record;
      },
      apply: async (record, { transaction } = {}) => {
        const config = Object.assign({}, record.config || {});
        if (mode === 'replace') {
          config.headers = headers;
        } else {
          config.headers = Object.assign({}, config.headers || {}, headers);
        }
        record.config = config;
        record.changed('config', true);
        await record.save(transaction ? { transaction } : undefined);
        return record;
      }
    });
  };

  /** 仅更新 sink.transformation */
  const saveSinkTransformation = async (authenticatePayload, { id, streamId, transformation } = {}) => {
    if (!id) {
      throw new Error('缺少 Sink ID');
    }
    const where = tenantWhere(authenticatePayload, { id });
    if (streamId != null && streamId !== '') {
      where.streamId = streamId;
    }
    const record = await models.sink.findOne({ where });
    if (!record) {
      throw new Error('Sink 不存在');
    }
    record.transformation = transformation;
    await record.save();
    return record;
  };

  const removeSink = async (authenticatePayload, { id, streamId } = {}) => {
    const where = tenantWhere(authenticatePayload, { id });
    if (streamId != null && streamId !== '') {
      where.streamId = streamId;
    }
    await models.sink.destroy({ where });
    return {};
  };

  const listSinks = async (authenticatePayload, { streamId }) => {
    const where = tenantWhere(authenticatePayload);
    if (streamId) where.streamId = streamId;
    return models.sink.findAll({ where, order: [['createdAt', 'DESC']] });
  };

  const getSink = async (authenticatePayload, { id, streamId } = {}) => {
    if (!id) {
      throw new Error('缺少 Sink ID');
    }
    const where = tenantWhere(authenticatePayload, { id });
    if (streamId != null && streamId !== '') {
      where.streamId = streamId;
    }
    const record = await models.sink.findOne({ where });
    if (!record) {
      throw new Error('Sink 不存在');
    }
    return record;
  };

  /** 写入批量事件到 Stream */
  const publishEvents = async (authenticatePayload, streamId, events) => {
    if (!Array.isArray(events) || !events.length) {
      throw new Error('events 不能为空');
    }
    const tenantId = utils.resolveTenantId(authenticatePayload);
    const records = await models.streamEvent.bulkCreate(
      events.map(event => ({
        streamId,
        tenantId,
        eventType: event.eventType || event.type,
        payload: event.payload,
        consumed: false,
        createdAt: new Date()
      }))
    );
    // 按 sink 配置批处理
    const sinks = await models.sink.findAll({ where: { tenantId, streamId, status: 'active' } });
    const results = [];
    for (const sink of sinks) {
      const filtered = records.filter(record => sink.eventTypes.length === 0 || sink.eventTypes.includes(record.eventType));
      if (filtered.length) {
        results.push(await services.sink.deliver(sink, filtered));
      }
    }
    if (results.every(item => item.success)) {
      await models.streamEvent.update({ consumed: true }, { where: { id: { [Op.in]: records.map(item => item.id) } } });
    }
    return { published: records.length, sinks: results };
  };

  fastify[options.name].services.stream = {
    createStream,
    saveStream,
    removeStream,
    listStreams,
    createSink,
    saveSink,
    saveSinkHeaders,
    saveSinkTransformation,
    removeSink,
    listSinks,
    getSink,
    publishEvents
  };
});
