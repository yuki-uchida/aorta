// node echo.mjs PORT: sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP.
import dgram from 'node:dgram';
import net from 'node:net';

const port = Number(process.argv[2]);
if (!(port > 0 && port < 65536)) process.exit(2);

net.createServer({ noDelay: true }, (socket) => {
  socket.on('data', (bytes) => socket.write(bytes));
  socket.on('error', () => socket.destroy());
}).listen({ port, host: '127.0.0.1', backlog: 128 });

const udp = dgram.createSocket('udp4');
udp.on('message', (bytes, from) => udp.send(bytes, from.port, from.address));
udp.bind(port, '127.0.0.1');
