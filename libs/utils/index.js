'use strict';

const fp = require('fastify-plugin');
const signature = require('./signature');
const common = require('./common');
const outbound = require('./outbound');
const outboundAuth = require('./outbound-auth');
const error = require('./error');

module.exports = fp(async (fastify, options) => {
  fastify[options.name].utils = Object.assign({}, signature, common, outbound, outboundAuth, error);
});
