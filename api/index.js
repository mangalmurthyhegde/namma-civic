// Namma Civic — Vercel serverless entry point.
// Exports the Express app; @vercel/node serves it as a serverless function.
// The app itself never calls app.listen() when required (see the
// require.main guard at the bottom of server/app.js), so this file is all
// the wiring Vercel needs. No build step: vercel.json rewrites every
// request to this function.
'use strict';
module.exports = require('../server/app');
