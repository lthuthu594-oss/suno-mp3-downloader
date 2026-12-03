// Vercel Serverless Function entry point.
// Reuses the exact same request handler as server.js — the download logic
// is not duplicated here. Vercel serves public/ statically and rewrites
// /api/* to this function (see vercel.json).
'use strict';
const { handleRequest } = require('../server.js');
module.exports = async (req, res) => {
  await handleRequest(req, res);
};
