"""Starts a program in a Windows job object and says what the whole tree of its processes has used.

python meter.py CWD PROGRAM ARG...   then one line of JSON for every line on stdin: "look" and the ids of the
processes that give it work, whose processor time comes as `load_cpu_s`. "stop" ends the tree.
The program's own output goes to the file named by METER_LOG, and METER_PRIORITY_CLASS is its priority. Standard library only.
"""
import ctypes as C
import ctypes.wintypes as W
import json
import os
import subprocess
import sys
import time

k32 = C.WinDLL("kernel32", use_last_error=True)
psapi = C.WinDLL("psapi", use_last_error=True)
ntdll = C.WinDLL("ntdll")
for f, res, args in [
    (k32.CreateJobObjectW, W.HANDLE, [C.c_void_p, W.LPCWSTR]),
    (k32.AssignProcessToJobObject, W.BOOL, [W.HANDLE, W.HANDLE]),
    (k32.SetInformationJobObject, W.BOOL, [W.HANDLE, C.c_int, C.c_void_p, W.DWORD]),
    (k32.QueryInformationJobObject, W.BOOL, [W.HANDLE, C.c_int, C.c_void_p, W.DWORD, C.c_void_p]),
    (k32.TerminateJobObject, W.BOOL, [W.HANDLE, W.UINT]),
    (k32.OpenProcess, W.HANDLE, [W.DWORD, W.BOOL, W.DWORD]),
    (k32.CloseHandle, W.BOOL, [W.HANDLE]),
    (k32.GetCurrentProcess, W.HANDLE, []),
    (k32.GetPriorityClass, W.DWORD, [W.HANDLE]),
    (k32.GetProcessTimes, W.BOOL, [W.HANDLE] + [C.POINTER(C.c_uint64)] * 4),
    (k32.SetPriorityClass, W.BOOL, [W.HANDLE, W.DWORD]),
    (k32.QueryProcessCycleTime, W.BOOL, [W.HANDLE, C.POINTER(C.c_uint64)]),
    (psapi.GetProcessMemoryInfo, W.BOOL, [W.HANDLE, C.c_void_p, W.DWORD]),
    (ntdll.NtResumeProcess, C.c_long, [W.HANDLE]),
]:
    f.restype, f.argtypes = res, args


# What `OpenProcess` says about a process that has ended since it was listed.
ENDED = 87


class Accounting(C.Structure):
    _fields_ = [("user", C.c_int64), ("kernel", C.c_int64), ("pu", C.c_int64), ("pk", C.c_int64),
                ("faults", W.DWORD), ("total", W.DWORD), ("active", W.DWORD), ("ended", W.DWORD)]


class Pids(C.Structure):
    _fields_ = [("assigned", W.DWORD), ("listed", W.DWORD), ("pid", C.c_size_t * 512)]


class Memory(C.Structure):
    _fields_ = [("cb", W.DWORD), ("faults", W.DWORD)] + [(n, C.c_size_t) for n in (
        "peak_ws", "ws", "a", "b", "c", "d", "pagefile", "peak_pagefile", "private", "private_ws")] + [("shared", C.c_uint64)]


class Limits(C.Structure):
    _fields_ = [("a", C.c_int64), ("b", C.c_int64), ("flags", W.DWORD), ("min", C.c_size_t), ("max", C.c_size_t),
                ("active", W.DWORD), ("affinity", C.c_size_t), ("prio", W.DWORD), ("sched", W.DWORD),
                ("io", C.c_uint64 * 6), ("proc_mem", C.c_size_t), ("job_mem", C.c_size_t), ("peak_proc", C.c_size_t), ("peak_job", C.c_size_t)]


def cycles_per_second():
    """The best of many runs of a millisecond, at high priority. On a busy computer longer ones are nearly all
    interrupted, and then the whole trial seems to have cost more, once six times as much."""
    me = k32.OpenProcess(0x1000, False, os.getpid())
    before = k32.GetPriorityClass(me)
    k32.SetPriorityClass(k32.GetCurrentProcess(), 0x80)
    best = 0
    for _ in range(100):
        a, b = C.c_uint64(), C.c_uint64()
        t0 = time.perf_counter()
        k32.QueryProcessCycleTime(me, C.byref(a))
        while time.perf_counter() - t0 < 0.001:
            pass
        k32.QueryProcessCycleTime(me, C.byref(b))
        best = max(best, (b.value - a.value) / (time.perf_counter() - t0))
    k32.SetPriorityClass(k32.GetCurrentProcess(), before)
    k32.CloseHandle(me)
    return best


def snapshot(job, hz):
    acc, pids = Accounting(), Pids()
    k32.QueryInformationJobObject(job, 1, C.byref(acc), C.sizeof(acc), None)
    k32.QueryInformationJobObject(job, 3, C.byref(pids), C.sizeof(pids), None)
    cycles = private_ws = 0
    for pid in pids.pid[:pids.listed]:
        h = k32.OpenProcess(0x1000 | 0x0010, False, pid)
        if not h and C.get_last_error() == ENDED:
            continue
        c, m = C.c_uint64(), Memory()
        m.cb = C.sizeof(m)
        # A number that is missing would look like a program that needs nothing.
        if not (h and k32.QueryProcessCycleTime(h, C.byref(c)) and psapi.GetProcessMemoryInfo(h, C.byref(m), C.sizeof(m))):
            raise C.WinError(C.get_last_error())
        private_ws += m.private_ws
        cycles += c.value
        k32.CloseHandle(h)
    return {"at": time.time(), "cpu_s": (acc.user + acc.kernel) / 1e7, "cycles_s": cycles / hz, "processes": acc.active,
            "private_ws_mb": private_ws / 1048576}


def seconds_of(pids, handles):
    """`handles` keeps a process that ends between two looks within reach."""
    total = 0
    for pid in pids:
        if pid not in handles:
            handles[pid] = k32.OpenProcess(0x1000, False, int(pid))
        made, ended, kernel, user = (C.c_uint64() for _ in range(4))
        if not (handles[pid] and k32.GetProcessTimes(handles[pid], *map(C.byref, (made, ended, kernel, user)))):
            raise C.WinError(C.get_last_error())
        total += kernel.value + user.value
    return total / 1e7


def main():
    hz = cycles_per_second()
    job = k32.CreateJobObjectW(None, None)
    lim = Limits()
    lim.flags = 0x2000  # the tree ends with us
    k32.SetInformationJobObject(job, 9, C.byref(lim), C.sizeof(lim))
    log = open(os.environ["METER_LOG"], "wb")
    began = time.time()
    p = subprocess.Popen(sys.argv[2:], cwd=sys.argv[1], stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=0x4 | int(os.environ.get("METER_PRIORITY_CLASS", "0")))
    k32.AssignProcessToJobObject(job, int(p._handle))
    ntdll.NtResumeProcess(int(p._handle))
    print(json.dumps({"began": began}), flush=True)
    handles = {}
    for line in sys.stdin:
        word, *load = line.split()
        if word == "stop":
            break
        print(json.dumps({**snapshot(job, hz), "load_cpu_s": seconds_of(load, handles)}), flush=True)
    last = snapshot(job, hz)
    k32.TerminateJobObject(job, 1)
    k32.QueryInformationJobObject(job, 9, C.byref(lim), C.sizeof(lim), None)
    last["peak_commit_mb"] = lim.peak_job / 1048576
    print(json.dumps(last), flush=True)


main()
