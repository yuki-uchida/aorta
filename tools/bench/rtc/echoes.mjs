// The programs that take part in the WebRTC library benchmark, and how each one is started.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inWork } from '../work.mjs';

const SCRIPTS = {
  aiortc: (port) => [inWork('rtc/work/aiortc/venv/Scripts/python.exe'), '-I', '-OO', inWork('rtc/work/aiortc/echo.py'), port],
  werift: (port) => ['node', inWork('rtc/work/werift/echo.mjs'), port],
};

const programOf = (echo) => (echo.endsWith('.exe') ? path.resolve(echo) : inWork('rtc/bin', `${echo}.exe`));

export function commandOf(echo, port) {
  return { run: SCRIPTS[echo]?.(String(port)) ?? [programOf(echo), String(port)], env: {} };
}

/** The first digits of the program's hash, so that a table never mixes two builds. */
export function buildOf(echo) {
  if (SCRIPTS[echo]) return undefined;
  return createHash('sha256').update(fs.readFileSync(programOf(echo))).digest('hex').slice(0, 12);
}
