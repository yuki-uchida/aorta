// `uws PORT` answers HTTP requests on 127.0.0.1:PORT with 1 KB and echoes WebSocket messages.
#include <cstdlib>
#include <string>

#include "App.h"

struct Socket {};

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    int port = std::atoi(argv[1]);
    if (port <= 0 || port > 65535) return 2;
    std::string body(1024, 'a');
    for (size_t i = 0; i < body.size(); i++) body[i] = static_cast<char>('a' + i % 26);
    bool listening = false;
    uWS::App()
        .ws<Socket>("/ws", {.compression = uWS::DISABLED,
                            .maxPayloadLength = 65536,
                            .idleTimeout = 0,
                            .message = [](auto *ws, std::string_view message, uWS::OpCode code) { ws->send(message, code, false); }})
        .get("/", [&body](auto *response, auto *) { response->writeHeader("Content-Type", "text/plain")->end(body); })
        .listen("127.0.0.1", port, [&listening](auto *socket) { listening = socket != nullptr; })
        .run();
    return listening ? 0 : 1;
}
