// `docs/benchmark/computers.json` says what each computer that measured is made of: {MACHINE: [{"since", PART: TEXT}]}.
// A new entry comes when a part changes, so that a jump in a chart can be held against an update of the system.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './build.mjs';

const FILE = path.join(ROOT, 'docs/benchmark/computers.json');
/** The numbers are from the SMBIOS specification (DSP0134, 7.18.2). */
const MEMORY_TYPES = { 24: 'DDR3', 26: 'DDR4', 34: 'DDR5' };
/** Windows translates the names of its power plans, but not their GUIDs. A name can also hold bytes that break the JSON. */
const POWER_PLANS = {
  '381b4222-f694-41f0-9685-ff5bb260df2e': 'Balanced', '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c': 'High performance',
  'a1841308-3541-4fab-bc81-f71556f20b4a': 'Power saver',
};
const ASK_WINDOWS = `
$cpu = @(Get-CimInstance Win32_Processor)[0]
$registry = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
ConvertTo-Json -Depth 3 -Compress @{
  cpu = $cpu.Name; cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors; cache_kb = $cpu.L3CacheSize
  memory = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { @{ gb = $_.Capacity / 1GB; type = $_.SMBIOSMemoryType; speed = $_.ConfiguredClockSpeed } })
  system = (Get-CimInstance Win32_OperatingSystem).Caption; release = $registry.DisplayVersion; build = "$($registry.CurrentBuild).$($registry.UBR)"
  power = [regex]::Match("$(powercfg /getactivescheme)", "[0-9a-f-]{36}").Value; antivirus = $(try { (Get-MpComputerStatus -ErrorAction Stop).RealTimeProtectionEnabled } catch {})
}`;

/** The parts that can change how long the same work takes. `found` is what Windows answers to `ASK_WINDOWS`. */
export function partsOf(found) {
  const modules = Map.groupBy(found.memory, ({ gb, type, speed }) => `${gb} GB ${MEMORY_TYPES[type] ?? 'of memory'} at ${speed} MT/s`);
  return {
    Processor: `${found.cpu.trim()}, ${found.cores} cores, ${found.threads} threads, ${found.cache_kb / 1024} MB of L3 cache`,
    Memory: [...modules].map(([kind, all]) => `${all.length} × ${kind}`).join(', '),
    System: `${found.system.trim()} ${found.release}, build ${found.build}`,
    'Power plan': POWER_PLANS[found.power] ?? 'one of its own',
    'Real-time protection of Microsoft Defender': { true: 'on', false: 'off' }[found.antivirus] ?? 'unknown',
  };
}

/** The entries of a computer after a session on the day `since`, in which it had `parts`. */
export function withParts(entries, parts, since) {
  const { since: _, ...last } = entries.at(-1) ?? {};
  return JSON.stringify(last) === JSON.stringify(parts) ? entries : [...entries, { since, ...parts }];
}

export const readComputers = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {});

export function noteComputer(machine, since = new Date().toLocaleDateString('sv')) {
  const found = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ASK_WINDOWS], { encoding: 'utf8' }));
  const computers = readComputers();
  computers[machine] = withParts(computers[machine] ?? [], partsOf(found), since);
  fs.writeFileSync(FILE, `${JSON.stringify(computers, null, 2)}\n`);
}
