"""`python app.py PORT` answers HTTP requests on 127.0.0.1:PORT with 1 KB and echoes WebSocket messages."""
import importlib.util
import sys

import uvicorn

# The implementation without the old protocol classes of `websockets` came with uvicorn 0.35.
SANSIO = importlib.util.find_spec("uvicorn.protocols.websockets.websockets_sansio_impl") is not None

BODY = bytes(97 + i % 26 for i in range(1024))
HEADERS = [(b"content-type", b"text/plain"), (b"content-length", b"1024")]


async def app(scope, receive, send):
    if scope["type"] == "http":
        await send({"type": "http.response.start", "status": 200, "headers": HEADERS})
        await send({"type": "http.response.body", "body": BODY})
    elif scope["type"] == "websocket":
        await receive()
        await send({"type": "websocket.accept"})
        while True:
            event = await receive()
            if event["type"] != "websocket.receive":
                return
            if event.get("bytes") is not None:
                await send({"type": "websocket.send", "bytes": event["bytes"]})
            else:
                await send({"type": "websocket.send", "text": event["text"]})


uvicorn.run(
    app, host="127.0.0.1", port=int(sys.argv[1]), loop="asyncio", http="httptools", ws="websockets-sansio" if SANSIO else "websockets", lifespan="off",
    log_level="critical", access_log=False, server_header=False, date_header=False, ws_per_message_deflate=False,
    ws_max_size=65536,
)
