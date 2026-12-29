// `node server.js PORT` answers HTTP requests on 127.0.0.1:PORT with 1 KB and echoes WebSocket messages.
import http from 'node:http';
import { WebSocketServer } from 'ws';

const body = Buffer.alloc(1024);
for (let i = 0; i < body.length; i++) body[i] = 97 + (i % 26);

const server = http.createServer((request, response) => {
  response.sendDate = false;
  response.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': body.length });
  response.end(body);
});
const sockets = new WebSocketServer({ server, perMessageDeflate: false, maxPayload: 65536 });
sockets.on('connection', (socket) => {
  socket.on('message', (message, isBinary) => socket.send(message, { binary: isBinary }));
  socket.on('error', () => {});
});
server.listen(Number(process.argv[2]), '127.0.0.1');
