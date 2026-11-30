'use strict';

/**
 * 并发 merge 写辅助：
 * - postgres：事务 + FOR UPDATE 行锁（多实例安全）
 * - sqlite：进程内 Promise 链串行（SQLite 不支持并发事务嵌套）
 * 其它方言回退到进程内锁，避免误用未验证的行锁语义。
 */
const createKeyedLock = () => {
  const locks = new Map();
  return async (id, runner) => {
    const key = String(id);
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => {
      release = resolve;
    });
    const current = previous.catch(() => {}).then(() => gate);
    locks.set(key, current);
    await previous.catch(() => {});
    try {
      return await runner();
    } finally {
      release();
      if (locks.get(key) === current) {
        locks.delete(key);
      }
    }
  };
};

const supportsRowLock = dialect => dialect === 'postgres';

/**
 * @param {object} params
 * @param {import('sequelize').Sequelize} params.sequelize
 * @param {Function} params.withProcessLock
 * @param {Function} params.loadRecord  async ({ transaction? }) => record
 * @param {Function} params.apply       async (record) => void  就地改 record 并 save
 */
const withMergeLock = async ({ sequelize, withProcessLock, loadRecord, apply }) => {
  const dialect = sequelize.getDialect();
  if (supportsRowLock(dialect)) {
    return sequelize.transaction(async transaction => {
      const record = await loadRecord({
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      return apply(record, { transaction });
    });
  }
  return withProcessLock(async () => {
    const record = await loadRecord({});
    return apply(record, {});
  });
};

module.exports = {
  createKeyedLock,
  supportsRowLock,
  withMergeLock
};
