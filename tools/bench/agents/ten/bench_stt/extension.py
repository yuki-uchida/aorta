"""Sends each sentence that the detector has found to OpenAI's transcription API, as the other contestants do.

TEN's assistant stops talking at the first words of a transcript, which a service that transcribes while it listens sends early.
With INTERRUPT=1 this sends some as soon as the detector hears a voice, the earliest that any service could.
"""
import json
import os
import struct

import httpx
from ten_runtime import AsyncExtension, AsyncTenEnv, AudioFrame, Cmd, CmdResult, Data, StatusCode

BEFORE = 16000  # bytes kept from before the sentence, half a second


class BenchSTT(AsyncExtension):
    async def on_init(self, ten_env: AsyncTenEnv) -> None:
        self.url, _ = await ten_env.get_property_string("url")
        self.sound = bytearray()
        self.speaking = False
        self.http = httpx.AsyncClient(timeout=30)

    async def on_audio_frame(self, ten_env: AsyncTenEnv, audio_frame: AudioFrame) -> None:
        self.sound += audio_frame.get_buf()
        if not self.speaking and len(self.sound) > 4 * BEFORE:
            del self.sound[:-BEFORE]

    async def on_cmd(self, ten_env: AsyncTenEnv, cmd: Cmd) -> None:
        await ten_env.return_result(CmdResult.create(StatusCode.OK, cmd))
        if cmd.get_name() == "start_of_sentence":
            self.speaking = True
            if os.environ.get("INTERRUPT"):
                await self.say(ten_env, "...", final=False)
            return
        self.speaking = False
        pcm, self.sound = bytes(self.sound), bytearray()
        n = len(pcm)
        wav = b"RIFF" + struct.pack("<I", 36 + n) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16) + b"data" + struct.pack("<I", n) + pcm
        answer = await self.http.post(self.url + "/audio/transcriptions", data={"model": "whisper-1"}, files={"file": ("a.wav", wav, "audio/wav")})
        await self.say(ten_env, answer.json()["text"], final=True)

    async def say(self, ten_env: AsyncTenEnv, text: str, final: bool) -> None:
        data = Data.create("asr_result")
        data.set_property_from_json(None, json.dumps({"text": text, "final": final, "metadata": {"session_id": "0"}}))
        await ten_env.send_data(data)

    async def on_stop(self, ten_env: AsyncTenEnv) -> None:
        await self.http.aclose()
