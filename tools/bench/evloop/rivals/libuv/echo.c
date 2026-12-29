/* echo PORT: sends back what it gets on 127.0.0.1:PORT, over TCP and over UDP. One thread, libuv's own loop. */
#include <stdlib.h>
#include <string.h>
#include <uv.h>

#define READ_SIZE 65536
static char read_buffer[READ_SIZE];
static uv_loop_t* loop;

typedef struct {
  uv_write_t req;
  char data[1];
} pending_t;

static void alloc_cb(uv_handle_t* handle, size_t suggested, uv_buf_t* buf) {
  (void)handle;
  (void)suggested;
  *buf = uv_buf_init(read_buffer, READ_SIZE);
}

static void closed_cb(uv_handle_t* handle) { free(handle); }

static void written_cb(uv_write_t* req, int status) {
  (void)status;
  free(req);
}

static void read_cb(uv_stream_t* stream, ssize_t n, const uv_buf_t* buf) {
  if (n < 0) {
    uv_close((uv_handle_t*)stream, closed_cb);
    return;
  }
  if (n == 0) return;
  uv_buf_t out = uv_buf_init(buf->base, (unsigned)n);
  int sent = uv_try_write(stream, &out, 1);
  if (sent == n) return;
  if (sent < 0) sent = 0;
  pending_t* rest = malloc(sizeof(pending_t) + (size_t)(n - sent));
  if (!rest) abort();
  memcpy(rest->data, buf->base + sent, (size_t)(n - sent));
  out = uv_buf_init(rest->data, (unsigned)(n - sent));
  if (uv_write(&rest->req, stream, &out, 1, written_cb)) free(rest);
}

static void connection_cb(uv_stream_t* server, int status) {
  if (status < 0) return;
  uv_tcp_t* client = malloc(sizeof(uv_tcp_t));
  if (!client) abort();
  uv_tcp_init(loop, client);
  if (uv_accept(server, (uv_stream_t*)client)) {
    uv_close((uv_handle_t*)client, closed_cb);
    return;
  }
  uv_tcp_nodelay(client, 1);
  uv_read_start((uv_stream_t*)client, alloc_cb, read_cb);
}

typedef struct {
  uv_udp_send_t req;
  char data[1];
} datagram_t;

static void sent_cb(uv_udp_send_t* req, int status) {
  (void)status;
  free(req);
}

static void recv_cb(uv_udp_t* socket, ssize_t n, const uv_buf_t* buf, const struct sockaddr* from, unsigned flags) {
  (void)flags;
  if (n < 0 || !from) return;
  uv_buf_t out = uv_buf_init(buf->base, (unsigned)n);
  if (uv_udp_try_send(socket, &out, 1, from) != UV_EAGAIN) return;
  datagram_t* copy = malloc(sizeof(datagram_t) + (size_t)n);
  if (!copy) abort();
  memcpy(copy->data, buf->base, (size_t)n);
  out = uv_buf_init(copy->data, (unsigned)n);
  if (uv_udp_send(&copy->req, socket, &out, 1, from, sent_cb)) free(copy);
}

int main(int argc, char** argv) {
  int port = argc == 2 ? atoi(argv[1]) : 0;
  if (port <= 0 || port > 65535) return 2;
  struct sockaddr_in here;
  if (uv_ip4_addr("127.0.0.1", port, &here)) return 1;
  loop = uv_default_loop();
  static uv_tcp_t server;
  static uv_udp_t udp;
  uv_tcp_init(loop, &server);
  uv_udp_init(loop, &udp);
  if (uv_tcp_bind(&server, (const struct sockaddr*)&here, 0)) return 1;
  if (uv_listen((uv_stream_t*)&server, 128, connection_cb)) return 1;
  if (uv_udp_bind(&udp, (const struct sockaddr*)&here, 0)) return 1;
  if (uv_udp_recv_start(&udp, alloc_cb, recv_cb)) return 1;
  return uv_run(loop, UV_RUN_DEFAULT);
}
