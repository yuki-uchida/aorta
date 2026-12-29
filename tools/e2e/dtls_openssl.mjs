// Runs the DTLS 1.2 server against OpenSSL s_client and the DTLS 1.2 client against OpenSSL
// s_server, with and without a HelloVerifyRequest cookie exchange, with both SRTP profiles, and compares
// the exported SRTP keys.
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

/** Waits until `child` has ended, and ends it after `ms`. */
async function ended(child, ms) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const timer = setTimeout(() => child.kill(), ms);
  await new Promise((resolve) => child.on('exit', resolve));
  clearTimeout(timer);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  }
  return r.stdout ?? '';
}

function pemFromHex(hex) {
  const b64 = Buffer.from(hex, 'hex').toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function parseServerRandom(text) {
  let dir = null;
  let cur = [];
  const flush = () => {
    if (dir === '>>>' && cur.length >= 46 && cur[0] === 2) {
      return Buffer.from(cur.slice(14, 46)).toString('hex');
    }
    return null;
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('<<<') || line.startsWith('>>>')) {
      const found = flush();
      if (found) return found;
      dir = line.slice(0, 3);
      cur = [];
      continue;
    }
    if (dir === null || !line.startsWith('    ')) continue;
    for (const tok of line.trim().split(/\s+/)) {
      if (/^[0-9a-fA-F]{2}$/.test(tok)) cur.push(parseInt(tok, 16));
    }
  }
  return flush();
}

function parseKeylog(text) {
  const m = /CLIENT_RANDOM\s+([0-9a-fA-F]{64})\s+([0-9a-fA-F]{96})/.exec(text);
  if (!m) throw new Error('no CLIENT_RANDOM in key log');
  return { clientRandom: m[1].toLowerCase(), master: m[2].toLowerCase() };
}

function tls12Prf(master, label, seed, len) {
  const labelSeed = Buffer.concat([Buffer.from(label, 'utf8'), seed]);
  let a = crypto.createHmac('sha256', master).update(labelSeed).digest();
  const parts = [];
  let have = 0;
  while (have < len) {
    const block = crypto.createHmac('sha256', master).update(Buffer.concat([a, labelSeed])).digest();
    parts.push(block);
    have += block.length;
    a = crypto.createHmac('sha256', master).update(a).digest();
  }
  return Buffer.concat(parts).subarray(0, len);
}

const SHA1 = 'SRTP_AES128_CM_SHA1_80';
const GCM = 'SRTP_AEAD_AES_128_GCM';
/** Two keys of 16 bytes and two salts of 14, which GCM has 12 of (RFC 7714, section 12). */
const exportedBytes = (profile) => (profile === GCM ? 56 : 60);

function srtpFromMaster(masterHex, clientRandomHex, serverRandomHex, length) {
  const master = Buffer.from(masterHex, 'hex');
  const seed = Buffer.concat([Buffer.from(clientRandomHex, 'hex'), Buffer.from(serverRandomHex, 'hex')]);
  return tls12Prf(master, 'EXTRACTOR-dtls_srtp', seed, length).toString('hex');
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
  const certOut = run(exe, [fingerprint, '0', 'cert']);
  const clientCertHex = /CERT=([0-9a-fA-F]+)/.exec(certOut)?.[1] ?? '';
  if (clientCertHex.length === 0) throw new Error('dtls_echo cert mode printed no certificate');
  const clientPem = path.join(tmp, 'client.pem');
  fs.writeFileSync(clientPem, pemFromHex(clientCertHex));

  let port = 44339;
  for (const [label, extra, profile] of [
    ['normal', [], SHA1], ['gcm', [], GCM], ['mtu-300', ['-mtu', '300'], GCM], ['p-256', ['-groups', 'P-256'], SHA1],
  ]) {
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
      '-use_srtp', profile,
      '-cert', path.join(tmp, 'c.pem'), '-key', path.join(tmp, 'k.pem'),
      '-keymatexport', 'EXTRACTOR-dtls_srtp', '-keymatexportlen', String(exportedBytes(profile)),
      ...extra,
    ], { cwd: tmp, stdio: ['pipe', 'pipe', 'pipe'] });
    let clientOut = '';
    let clientErr = '';
    client.stdout.on('data', (d) => { clientOut += d.toString(); });
    client.stderr.on('data', (d) => { clientErr += d.toString(); });
    client.stdin.write('Q\n');
    await ended(client, 8000);
    await ended(server, 2000);
    const ms = Date.now() - started;
    const mine = /SRTP=([0-9a-fA-F]+)/.exec(serverOut)?.[1]?.toLowerCase() ?? '';
    const theirs = /Keying material:\s*([0-9a-fA-F]+)/.exec(clientOut)?.[1]?.toLowerCase() ?? '';
    console.log(`--- ${label} (${ms} ms) ---`);
    if (serverOut) process.stdout.write(serverOut.endsWith('\n') ? serverOut : serverOut + '\n');
    if (serverErr) process.stdout.write(serverErr);
    console.log(clientOut.trim());
    if (clientErr) console.log(clientErr.trim());
    if (mine.length !== 2 * exportedBytes(profile) || theirs !== mine) {
      console.log(`MISMATCH: ours=${mine} openssl=${theirs}`);
      failed = true;
    } else {
      console.log(`keys match: ${mine}`);
    }
  }

  for (const [label, extra, profile] of [
    ['client-no-cookie', [], SHA1], ['client-cookie', ['-listen'], SHA1], ['client-gcm', [], GCM],
  ]) {
    const started = Date.now();
    const portText = String(port++);
    const keylogPath = path.join(tmp, `keylog-${portText}.txt`);
    const msgPath = path.join(tmp, `msg-${portText}.txt`);
    server = spawn(openssl, [
      's_server', '-quiet', '-dtls1_2', '-accept', `127.0.0.1:${portText}`,
      '-use_srtp', profile,
      '-Verify', '1', '-CAfile', clientPem,
      '-cert', path.join(tmp, 'c.pem'), '-key', path.join(tmp, 'k.pem'),
      '-keymatexport', 'EXTRACTOR-dtls_srtp', '-keymatexportlen', String(exportedBytes(profile)),
      '-keylogfile', keylogPath, '-msg', '-msgfile', msgPath,
      '-naccept', '1', '-ign_eof',
      ...extra,
    ], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
    let serverOut = '';
    let serverErr = '';
    server.stdout.on('data', (d) => { serverOut += d.toString(); });
    server.stderr.on('data', (d) => { serverErr += d.toString(); });
    await sleep(350);
    client = spawn(exe, [fingerprint, portText, 'client'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let clientOut = '';
    let clientErr = '';
    client.stdout.on('data', (d) => { clientOut += d.toString(); });
    client.stderr.on('data', (d) => { clientErr += d.toString(); });
    await ended(client, 8000);
    await ended(server, 2000);
    const ms = Date.now() - started;
    const mine = /SRTP=([0-9a-fA-F]+)/.exec(clientOut)?.[1]?.toLowerCase() ?? '';
    let theirs = '';
    try {
      const kl = parseKeylog(fs.readFileSync(keylogPath, 'utf8'));
      const serverRandom = parseServerRandom(fs.readFileSync(msgPath, 'utf8'));
      if (serverRandom) theirs = srtpFromMaster(kl.master, kl.clientRandom, serverRandom, exportedBytes(profile));
    } catch (e) {
      console.log(`could not read OpenSSL exported keys: ${e}`);
    }
    console.log(`--- ${label} (${ms} ms) ---`);
    if (clientOut) process.stdout.write(clientOut.endsWith('\n') ? clientOut : clientOut + '\n');
    if (clientErr) process.stdout.write(clientErr);
    if (serverOut) console.log(serverOut.trim());
    if (serverErr) console.log(serverErr.trim());
    if (mine.length !== 2 * exportedBytes(profile) || theirs !== mine) {
      console.log(`MISMATCH: ours=${mine} openssl=${theirs}`);
      failed = true;
    } else {
      console.log(`keys match: ${mine}`);
    }
  }
} catch (e) {
  console.error(String(e?.stack ?? e));
  failed = true;
} finally {
  try { client?.kill(); } catch {}
  try { server?.kill(); } catch {}
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
}
process.exit(failed ? 1 : 0);
