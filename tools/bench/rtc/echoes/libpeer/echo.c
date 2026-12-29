/* A WebRTC echo on libpeer: "echo PORT" answers one SDP offer per HTTP request
   and sends audio packets and data channel messages back. Each call runs on its
   own thread, as in the examples of libpeer. */
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <usrsctp.h>
#include <winsock2.h>

#include "peer.h"
#include "peer_connection.h"
#include "sctp.h"

/* A call whose peer leaves without a word lives on for 15 s, so this is far
   above the number of calls in use. */
#define MAX_CALLS 4096
#define REQUEST_LIMIT 16384
#define ANSWER_LIMIT 16384
#define CONNECT_TIMEOUT_MS 20000
#define MAX_SECTIONS 8

typedef struct {
  PeerConnection* pc;
  int datachannel;
} Call;

static volatile LONG calls;

static void on_audio(uint8_t* payload, size_t size, void* user) {
  peer_connection_send_audio(((Call*)user)->pc, payload, size);
}

static void on_message(char* message, size_t size, void* user, uint16_t sid) {
  Sctp* sctp = peer_connection_get_sctp(((Call*)user)->pc);
  sctp_outgoing_data(sctp, message, size, (SctpDataPpid)sctp->ppid, sid);
}

/* libpeer only tracks its state when this callback is set. */
static void on_state(PeerConnectionState state, void* user) {
  (void)state;
  (void)user;
}

static void end_call(Call* call) {
  if (call->datachannel) {
    /* libpeer registers the association with usrsctp and never removes it. */
    Sctp* sctp = peer_connection_get_sctp(call->pc);
    peer_connection_destroy(call->pc);
    usrsctp_deregister_address(sctp);
  } else {
    peer_connection_destroy(call->pc);
  }
  free(call);
  InterlockedDecrement(&calls);
}

/* The loop blocks in select() inside libpeer, so it needs no sleep. */
static void* run_call(void* argument) {
  Call* call = argument;
  ULONGLONG deadline = GetTickCount64() + CONNECT_TIMEOUT_MS;
  for (;;) {
    peer_connection_loop(call->pc);
    PeerConnectionState state = peer_connection_get_state(call->pc);
    if (state == PEER_CONNECTION_CLOSED || state == PEER_CONNECTION_FAILED) break;
    /* A call that is up is CONNECTED, and was COMPLETED in the older versions. */
    int is_new = state == PEER_CONNECTION_NEW || state == PEER_CONNECTION_CHECKING;
    if (is_new && GetTickCount64() > deadline) break;
  }
  end_call(call);
  return NULL;
}

/* One SDP media section: its first line "m=KIND ..." and everything below it. */
typedef struct {
  const char* start;
  size_t size;
  char kind[16];
  char mid[32];
} Section;

static int split_sections(const char* sdp, Section* sections) {
  int count = 0;
  for (const char* line = sdp; *line;) {
    const char* end = strchr(line, '\n');
    const char* next = end ? end + 1 : line + strlen(line);
    if (strncmp(line, "m=", 2) == 0 && count < MAX_SECTIONS) {
      Section* section = &sections[count++];
      memset(section, 0, sizeof *section);
      section->start = line;
      sscanf(line + 2, "%15s", section->kind);
    }
    if (count > 0) {
      Section* section = &sections[count - 1];
      section->size = (size_t)(next - section->start);
      if (strncmp(line, "a=mid:", 6) == 0) sscanf(line + 6, "%31s", section->mid);
    }
    line = next;
  }
  return count;
}

/* Copies the lines of text that do not start with skip. */
static void copy_lines(char* out, const char* text, size_t size, const char* skip) {
  const char* stop = text + size;
  for (const char* line = text; line < stop;) {
    const char* end = memchr(line, '\n', (size_t)(stop - line));
    const char* next = end ? end + 1 : stop;
    if (strncmp(line, skip, strlen(skip)) != 0) strncat(out, line, (size_t)(next - line));
    line = next;
  }
}

/* libpeer writes its sections in a fixed order with fixed mids and the
   candidates at the very end. An answer has to follow the offer: same order,
   same mids, candidates in the first (bundled) section. */
static void arrange_answer(char* out, const char* offer, const char* answer) {
  Section offered[MAX_SECTIONS], answered[MAX_SECTIONS];
  int offered_count = split_sections(offer, offered);
  int answered_count = split_sections(answer, answered);
  out[0] = '\0';
  if (answered_count == 0) return;

  copy_lines(out, answer, (size_t)(answered[0].start - answer), "a=group:");
  strcat(out, "a=group:BUNDLE");
  for (int i = 0; i < offered_count; i++) {
    strcat(out, " ");
    strcat(out, offered[i].mid);
  }
  strcat(out, "\r\n");

  const Section* last = &answered[answered_count - 1];
  const char* candidates = strstr(last->start, "a=candidate:");
  for (int i = 0; i < offered_count; i++) {
    for (int j = 0; j < answered_count; j++) {
      if (strcmp(offered[i].kind, answered[j].kind) != 0) continue;
      size_t size = answered[j].size;
      if (candidates && &answered[j] == last) size = (size_t)(candidates - last->start);
      copy_lines(out, answered[j].start, size, "a=mid:");
      sprintf(out + strlen(out), "a=mid:%s\r\n", offered[i].mid);
      if (i == 0 && candidates) strcat(out, candidates);
    }
  }
}

static int start_call(const char* offer, char* answer) {
  if (InterlockedIncrement(&calls) > MAX_CALLS) {
    InterlockedDecrement(&calls);
    return -1;
  }
  Call* call = calloc(1, sizeof *call);
  if (!call) {
    InterlockedDecrement(&calls);
    return -1;
  }
  call->datachannel = strstr(offer, "m=application") != NULL;
  PeerConfiguration config = {
      .audio_codec = strstr(offer, "m=audio") ? CODEC_OPUS : CODEC_NONE,
      .datachannel = call->datachannel ? DATA_CHANNEL_STRING : DATA_CHANNEL_NONE,
      .onaudiotrack = on_audio,
      .user_data = call,
  };
  call->pc = peer_connection_create(&config);
  if (!call->pc) {
    free(call);
    InterlockedDecrement(&calls);
    return -1;
  }
  peer_connection_oniceconnectionstatechange(call->pc, on_state);
  peer_connection_ondatachannel(call->pc, on_message, NULL, NULL);
  peer_connection_set_remote_description(call->pc, offer, SDP_TYPE_OFFER);
  const char* local = peer_connection_create_answer(call->pc);

  pthread_t thread;
  if (!local || strlen(local) * 2 >= ANSWER_LIMIT) {
    end_call(call);
    return -1;
  }
  arrange_answer(answer, offer, local);
  if (pthread_create(&thread, NULL, run_call, call) != 0) {
    end_call(call);
    return -1;
  }
  pthread_detach(thread);
  return 0;
}

/* Reads one request and returns its body, or NULL. */
static char* read_request(SOCKET client, char* request) {
  int size = 0;
  for (;;) {
    int got = recv(client, request + size, REQUEST_LIMIT - 1 - size, 0);
    if (got <= 0) return NULL;
    size += got;
    request[size] = '\0';
    char* body = strstr(request, "\r\n\r\n");
    if (!body) continue;
    body += 4;
    const char* header = request;
    while (header < body && _strnicmp(header, "Content-Length:", 15) != 0) {
      header = strstr(header, "\r\n") + 2;
    }
    if (header >= body) return NULL;
    if (request + size - body >= atoi(header + 15)) return body;
  }
}

static void serve(SOCKET client) {
  static char request[REQUEST_LIMIT], answer[ANSWER_LIMIT], response[ANSWER_LIMIT + 256];
  char* offer = read_request(client, request);
  if (!offer) return;
  if (start_call(offer, answer) != 0) {
    const char* refused = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    send(client, refused, (int)strlen(refused), 0);
    return;
  }
  int size = snprintf(response, sizeof response,
                      "HTTP/1.1 201 Created\r\nContent-Type: application/sdp\r\n"
                      "Content-Length: %zu\r\nConnection: close\r\n\r\n%s",
                      strlen(answer), answer);
  send(client, response, size, 0);
}

int main(int argc, char** argv) {
  if (argc != 2) return 2;
  /* libpeer prints to stdout from a place its log level does not cover. */
  if (!freopen("NUL", "w", stdout)) return 1;
  WSADATA data;
  if (WSAStartup(MAKEWORD(2, 2), &data) != 0 || peer_init() != 0) return 1;

  SOCKET listener = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in address = {.sin_family = AF_INET, .sin_port = htons((u_short)atoi(argv[1]))};
  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (bind(listener, (struct sockaddr*)&address, sizeof address) != 0 || listen(listener, SOMAXCONN) != 0) return 1;

  for (;;) {
    SOCKET client = accept(listener, NULL, NULL);
    if (client == INVALID_SOCKET) continue;
    serve(client);
    closesocket(client);
  }
}
