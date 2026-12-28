"""python raised.py PROGRAM ARG... : runs a program and gives it and all that it starts "above normal" priority. Looks for new processes every 50 ms."""
import ctypes as C
import ctypes.wintypes as W
import subprocess
import sys
import time

k32 = C.WinDLL("kernel32", use_last_error=True)
ABOVE_NORMAL = 0x8000


class Entry(C.Structure):
    _fields_ = [("size", W.DWORD), ("usage", W.DWORD), ("pid", W.DWORD), ("heap", C.c_size_t), ("module", W.DWORD), ("threads", W.DWORD),
                ("parent", W.DWORD), ("base", W.LONG), ("flags", W.DWORD), ("exe", W.WCHAR * 260)]


k32.CreateToolhelp32Snapshot.restype = W.HANDLE
k32.Process32FirstW.argtypes = k32.Process32NextW.argtypes = [W.HANDLE, C.POINTER(Entry)]
k32.OpenProcess.restype = W.HANDLE
k32.SetPriorityClass.argtypes = [W.HANDLE, W.DWORD]
k32.CloseHandle.argtypes = [W.HANDLE]


def processes():
    snap, e = k32.CreateToolhelp32Snapshot(2, 0), Entry()
    e.size = C.sizeof(e)
    more = k32.Process32FirstW(snap, C.byref(e))
    while more:
        yield e.pid, e.parent
        more = k32.Process32NextW(snap, C.byref(e))
    k32.CloseHandle(snap)


child = subprocess.Popen(sys.argv[1:], creationflags=ABOVE_NORMAL)
ours = {child.pid}
while child.poll() is None:
    alive = dict(processes())
    ours &= alive.keys()
    new = {p for p, parent in alive.items() if parent in ours and p not in ours}
    while new:
        for p in new:
            h = k32.OpenProcess(0x0200, False, p)
            if h:
                k32.SetPriorityClass(h, ABOVE_NORMAL)
                k32.CloseHandle(h)
        ours |= new
        new = {p for p, parent in alive.items() if parent in ours and p not in ours}
    time.sleep(0.05)
sys.exit(child.returncode)
