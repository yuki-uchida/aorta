"""Patches TEN's main_python/extension.py so VAD start_of_sentence triggers the existing
LLM/TTS interruption path and forwards a `flush` command to websocket_server when wired.

Normal (non-interrupt) graphs do not connect `start_of_sentence` to `main_control`, so
their behavior is unchanged.
"""
import re
import sys
from pathlib import Path

MARKER = "# bench-vad-interrupt"


def patch_source(source: str) -> str:
    if MARKER in source:
        return source
    # Route `start_of_sentence` in on_cmd to the controller's existing `_interrupt()` and flush.
    cmd_pat = re.compile(r"^(    async def on_cmd\([^)]*\)\s*(?:->\s*[^:]+)?:\s*\n)", re.M)
    handler = (
        f"        {MARKER}\n"
        '        if cmd.get_name() == "start_of_sentence":\n'
        "            await self._interrupt()\n"
        "            await ten_env.return_result(CmdResult.create(StatusCode.OK, cmd))\n"
        "            return\n"
    )
    if cmd_pat.search(source):
        patched = cmd_pat.sub(lambda m: m.group(1) + handler, source, count=1)
    else:
        # Older releases without an explicit on_cmd override: add one on the extension class.
        cls_pat = re.compile(r"^(class\s+\w+\([^)]*AsyncExtension[^)]*\):\s*\n)", re.M)
        if not cls_pat.search(source):
            raise RuntimeError("could not find AsyncExtension class in main_python/extension.py")
        method = (
            f"    {MARKER}\n"
            "    async def on_cmd(self, ten_env, cmd):\n"
            '        if cmd.get_name() == "start_of_sentence":\n'
            "            await self._interrupt()\n"
            "            await ten_env.return_result(CmdResult.create(StatusCode.OK, cmd))\n"
            "            return\n"
            "        await super().on_cmd(ten_env, cmd)\n\n"
        )
        patched = cls_pat.sub(lambda m: m.group(1) + method, source, count=1)

    # Ensure `_interrupt` targets websocket_server (via `flush` cmd) if it only targeted agora_rtc.
    if "agora_rtc" in patched and "websocket_server" not in patched:
        patched = patched.replace('"agora_rtc"', '"websocket_server"')
    return patched


def main() -> None:
    path = Path(sys.argv[1])
    updated = patch_source(path.read_text(encoding="utf-8"))
    assert MARKER in updated, "patch_interrupt.py did not apply"
    path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
