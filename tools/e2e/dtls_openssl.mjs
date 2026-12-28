// Runs the DTLS 1.2 server against OpenSSL 3.1 s_client and compares the exported SRTP keys.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { oneAtATime } from './apps_helper.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const blood = process.env.BLOOD || 'blood';
const opensslCandidates = [
  process.env.OPENSSL,
  'C:/Program Files/Git/mingw64/bin/openssl.exe',
  'C:/msys64/mingw64/bin/openssl.exe',
  '/mingw64/bin/openssl',
  'openssl',
].filter(Boolean);
const openssl = opensslCandidates.find((p) => !p.includes('/') || !/^[A-Za-z]:/.test(p) || fs.existsSync(p)) ?? 'openssl';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dtls-e2e-'));
const exe = path.join(tmp, process.platform === 'win32' ? 'dtls_echo.exe' : 'dtls_echo');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  }
  return r.stdout ?? '';
}

let server = null;
let client = null;
let failed = false;
try {
  run(openssl, ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', path.join(tmp, 'k.pem')]);
  run(openssl, ['req', '-new', '-x509', '-key', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'), '-days', '1', '-subj', '/CN=rtc']);
  run(openssl, ['x509', '-in', path.join(tmp, 'c.pem'), '-outform', 'DER', '-out', path.join(tmp, 'c.der')]);
  const fingerprint = crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, 'c.der'))).digest('hex');
  console.log(`openssl ${run(openssl, ['version']).trim()}`);
  console.log(`blood build dtls_echo.main`);
  oneAtATime(() => run(blood, ['build', 'dtls_echo.main', '-o', exe], { timeout: 100_000 }));

  let port = 44339;
  for (const [label, extra] of [['normal', []], ['mtu-300', ['-mtu', '300']], ['p-256', ['-groups', 'P-256']]]) {
    const started = Date.now();
    const portText = String(port++);
    server = spawn(exe, [fingerprint, portText], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let serverOut = '';
    let serverErr = '';
    server.stdout.on('data', (d) => { serverOut += d.toString(); });
    server.stderr.on('data', (d) => { serverErr += d.toString(); });
    await sleep(350);
    client = spawn(openssl, [
      's_client', '-dtls1_2', '-connect', `127.0.0.1:${portText}`,
      '-use_srtp', 'SRTP_AES128_CM_SHA1_80',
      '-cert', path.join(tmp, 'c.pem'), '-key', path.join(tmp, 'k.pem'),
      '-keymatexport', 'EXTRACTOR-dtls_srtp', '-keymatexportlen', '60',
      ...extra,
    ], { cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
    let clientOut = '';
    let clientErr = '';
    client.stdout.on('data', (d) => { clientOut += d.toString(); });
    client.stderr.on('data', (d) => { clientErr += d.toString(); });
    client.stdin.write('Q\n');
    await Promise.race([
      new Promise((resolve) => client.on('exit', resolve)),
      sleep(8000).then(() => { try { client.kill(); } catch {} }),
    ]);
    await Promise.race([
      new Promise((resolve) => server.on('exit', resolve)),
      sleep(2000).then(() => { try { server.kill(); } catch {} }),
    ]);
    const ms = Date.now() - started;
    const mine = /SRTP=([0-9a-fA-F]+)/.exec(serverOut)?.[1]?.toLowerCase() ?? '';
    const theirs = /Keying material:\s*([0-9a-fA-F]+)/.exec(clientOut)?.[1]?.toLowerCase() ?? '';
    console.log(`--- ${label} (${ms} ms) ---`);
    if (serverOut) process.stdout.write(serverOut.endsWith('\n') ? serverOut : serverOut + '\n');
    if (serverErr) process.stdout.write(serverErr);
    console.log(clientOut.trim());
    if (clientErr) console.log(clientErr.trim());
    if (mine.length !== 120 || theirs !== mine) {
      console.log(`MISMATCH: ours=${mine} openssl=${theirs}`);
      failed = true;
    } else {
      console.log(`keys match: ${mine}`);
    }
    try { client = null; server = null; } catch {}
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
  failed = true;
} finally {
  try { client?.kill(); } catch {}
  try { server?.kill(); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
