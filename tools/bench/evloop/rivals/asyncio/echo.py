"""echo.py PORT: sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP. asyncio's protocols."""
import asyncio
import socket
import sys


class Stream(asyncio.Protocol):
    def connection_made(self, transport):
        self.transport = transport
        transport.get_extra_info("socket").setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

    def data_received(self, data):
        self.transport.write(data)


class Datagrams(asyncio.DatagramProtocol):
    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        self.transport.sendto(data, addr)

    def error_received(self, exc):
        pass


async def main(port):
    loop = asyncio.get_running_loop()
    await loop.create_datagram_endpoint(Datagrams, local_addr=("127.0.0.1", port))
    server = await loop.create_server(Stream, "127.0.0.1", port, backlog=128)
    await server.serve_forever()


port = int(sys.argv[1])
if not 0 < port < 65536:
    sys.exit(2)
asyncio.run(main(port))
