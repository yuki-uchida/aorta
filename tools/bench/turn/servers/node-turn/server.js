// node-turn 0.0.6 with the settings of the comparison. Usage: node server.js PORT. It has no TCP listener.
'use strict';
const Turn = require('node-turn');

const port = Number(process.argv[2]);
if (!port) throw new Error('usage: node server.js PORT');

new Turn({
  listeningPort: port,
  listeningIps: ['127.0.0.1'],
  relayIps: ['127.0.0.1'],
  authMech: 'long-term',
  credentials: { user: 'pass' },
  realm: 'bench',
  debugLevel: 'OFF',
  log: () => {},
}).start();
