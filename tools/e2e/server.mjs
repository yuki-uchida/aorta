// Starts one of our apps, waits for its TCP port, keeps its output and stops
// exactly the process it started.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const OUTPUT_LIMIT = 200_000;
const TIMED_OUT = Symbol('timed out');
const active = new Set();
let hooksInstalled = false;

async function settledOrTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  process.on('exit', () => {
    for (const handle of active) handle.killNow();
  });
  process.on('SIGINT', () => stopAllAndExit(130));
  process.on('SIGTERM', () => stopAllAndExit(143));
}

async function stopAllAndExit(code) {
  await Promise.allSettled([...active].map((handle) => handle.stop()));
  process.exit(code);
}

function trimOutput(text) {
  return text.length > OUTPUT_LIMIT ? text.slice(text.length - OUTPUT_LIMIT) : text;
}

function tail(text, max = 4000) {
  const clean = text.trim();
  return clean.length > max ? `...${clean.slice(clean.length - max)}` : clean;
}

function connectOnce(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error('connect timed out'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/**
 * Resolve once a TCP connection to host:port succeeds. Retries until timeoutMs.
 * `canContinue` returning false stops the wait at the next poll.
 */
export async function waitForPort(port, { host = '127.0.0.1', timeoutMs = 10_000, intervalMs = 40, canContinue } = {}) {
  const deadline = performance.now() + timeoutMs;
  let lastError = null;
  for (;;) {
    if (canContinue && !canContinue()) throw new Error(`stopped waiting for ${host}:${port}`);
    const remaining = deadline - performance.now();
    try {
      await connectOnce(host, port, Math.max(50, Math.min(500, remaining)));
      return;
    } catch (err) {
      lastError = err;
    }
    if (performance.now() >= deadline) {
      throw new Error(`nothing answered on ${host}:${port} within ${timeoutMs} ms (${lastError?.code ?? lastError?.message ?? 'no answer'})`);
    }
    await delay(intervalMs);
  }
}

function killTree(pid) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.once('error', () => resolve(false));
    killer.once('exit', (code) => resolve(code === 0));
  });
}

/**
 * Spawn an executable, wait until its port accepts TCP connections and return
 * a handle. `exited` resolves with { code, signal }; `stop()` ends only this
 * process (and on Windows its process tree). Output is kept in `stdout`,
 * `stderr` and `output` for error messages.
 */
export async function startServer(executable, args = [], options = {}) {
  if (!Array.isArray(args)) {
    options = args ?? {};
    args = [];
  }
  const { port, host = '127.0.0.1', cwd = process.cwd(), env = {}, timeoutMs = 15_000, name = executable } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('startServer needs options.port (0..65535; 0 waits for a printed URL)');

  installHooks();
  const startedAt = performance.now();
  const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable);
  let command = executable;
  let commandArgs = args;
  if (isBatch) {
    // CreateProcess cannot start a .cmd directly; cmd /s /c strips the outer quotes.
    const quote = (arg) => `"${String(arg).replace(/"/g, '""')}"`;
    command = process.env.ComSpec || 'cmd.exe';
    commandArgs = ['/d', '/s', '/c', `"${[executable, ...args].map(quote).join(' ')}"`];
  }
  const child = spawn(command, commandArgs, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: isBatch,
  });
  let stdout = '';
  let stderr = '';
  let exitInfo = null;
  let spawnError = null;
  let resolveExit;
  const exited = new Promise((resolve) => {
    resolveExit = resolve;
  });
  const finish = (info) => {
    if (exitInfo) return;
    exitInfo = info;
    active.delete(handle);
    resolveExit(info);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout = trimOutput(stdout + chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderr = trimOutput(stderr + chunk);
  });
  child.once('error', (err) => {
    if (child.pid === undefined) spawnError = err;
    if (child.pid === undefined) finish({ code: null, signal: null, error: err });
  });
  child.once('exit', (code, signal) => finish({ code, signal }));

  const describe = () => `[${name} ${executable} ${args.join(' ')}]`;
  const outputText = () => {
    const parts = [];
    if (stdout.trim()) parts.push(`stdout:\n${tail(stdout)}`);
    if (stderr.trim()) parts.push(`stderr:\n${tail(stderr)}`);
    return parts.length ? `\n${parts.join('\n')}` : '\n(no output)';
  };

  let resolvedPort = port;
  let resolvedUrl = null;
  const handle = {
    name,
    executable,
    args: [...args],
    host,
    get port() {
      return resolvedPort;
    },
    get url() {
      return resolvedUrl ?? `http://${host}:${resolvedPort}`;
    },
    get pid() {
      return child.pid;
    },
    get exitCode() {
      return exitInfo ? exitInfo.code : child.exitCode;
    },
    get signalCode() {
      return exitInfo ? exitInfo.signal : child.signalCode;
    },
    get running() {
      return exitInfo === null && !spawnError;
    },
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    get output() {
      return `stdout:\n${stdout}stderr:\n${stderr}`;
    },
    exited,
    /** Kill only the process this handle started; safe to call more than once. */
    async stop() {
      if (exitInfo) return exitInfo;
      if (child.pid === undefined) return { code: null, signal: null };
      if (process.platform === 'win32') {
        const killed = await killTree(child.pid);
        if (!killed && exitInfo === null) child.kill();
      } else {
        child.kill('SIGTERM');
      }
      let result = await settledOrTimeout(exited, 3000);
      if (result === TIMED_OUT && exitInfo === null) {
        child.kill('SIGKILL');
        result = await settledOrTimeout(exited, 1000);
      }
      // A grandchild may still hold the pipes open after the main process exits.
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        stream.destroy();
        stream.unref?.();
      }
      return exitInfo ?? result;
    },
    // Synchronous last resort for the 'exit' hook.
    killNow() {
      if (exitInfo === null && child.pid !== undefined) {
        try {
          child.kill();
        } catch {
          // The process is already gone.
        }
      }
    },
  };

  active.add(handle);

  const printedUrl = () => {
    const match = /https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?/.exec(stdout);
    if (!match) return null;
    return `http://127.0.0.1:${match[1]}/`;
  };

  try {
    for (;;) {
      if (spawnError) {
        throw new Error(`could not start ${describe()}: ${spawnError.message}`);
      }
      if (exitInfo) {
        throw new Error(`${describe()} exited before ${port === 0 ? 'printing its URL' : `${host}:${port} answered`} (code ${exitInfo.code}, signal ${exitInfo.signal})${outputText()}`);
      }
      const remaining = timeoutMs - (performance.now() - startedAt);
      if (port === 0) {
        const url = printedUrl();
        if (url) {
          resolvedUrl = url;
          resolvedPort = Number(new URL(url).port);
          try {
            await connectOnce('127.0.0.1', resolvedPort, 300);
            return handle;
          } catch (err) {
            if (remaining <= 0) {
              throw new Error(`${describe()} printed ${url} but it did not answer within ${timeoutMs} ms (${err.code ?? err.message})${outputText()}`);
            }
          }
        } else if (remaining <= 0) {
          throw new Error(`${describe()} did not print a URL like http://127.0.0.1:PORT/ within ${timeoutMs} ms${outputText()}`);
        }
      } else {
        try {
          await connectOnce(host, port, 300);
          return handle;
        } catch (err) {
          if (spawnError) {
            throw new Error(`could not start ${describe()}: ${spawnError.message}`);
          }
          if (exitInfo) {
            throw new Error(`${describe()} exited before ${host}:${port} answered (code ${exitInfo.code}, signal ${exitInfo.signal})${outputText()}`);
          }
          if (remaining <= 0) {
            throw new Error(`${describe()} did not answer on ${host}:${port} within ${timeoutMs} ms (${err.code ?? err.message})${outputText()}`);
          }
        }
      }
      await delay(Math.min(40, Math.max(1, remaining)));
    }
  } catch (err) {
    await handle.stop();
    throw err;
  }
}

/** Start an app that takes `--port 0` and prints the URL it listens on. */
export async function startUrlServer(executable, args = [], options = {}) {
  if (!Array.isArray(args)) {
    options = args ?? {};
    args = [];
  }
  return startServer(executable, args, { ...options, port: 0 });
}
