"""Where every thread of a process is right now: python stacks.py <pid>. For programs built with debug information (profile fast)."""
import ctypes as C, ctypes.wintypes as W, sys
k, d = C.WinDLL("kernel32", use_last_error=True), C.WinDLL("dbghelp", use_last_error=True)
P, Q = C.c_void_p, C.c_uint64
k.OpenProcess.restype = k.OpenThread.restype = k.CreateToolhelp32Snapshot.restype = P
class TE(C.Structure): _fields_ = [("size", W.DWORD), ("u", W.DWORD), ("tid", W.DWORD), ("pid", W.DWORD), ("b", W.LONG), ("p", W.LONG), ("f", W.DWORD)]
class Addr(C.Structure): _fields_ = [("Offset", Q), ("Segment", W.WORD), ("Mode", C.c_int)]
class Frame(C.Structure): _fields_ = [("PC", Addr), ("Ret", Addr), ("Frm", Addr), ("Stk", Addr), ("B", Addr), ("Table", P), ("Params", Q * 4), ("Far", W.BOOL), ("Virtual", W.BOOL), ("Res", Q * 3), ("Kd", C.c_byte * 256)]
class Sym(C.Structure): _fields_ = [("Size", W.ULONG), ("Type", W.ULONG), ("Res", Q * 2), ("Index", W.ULONG), ("Sz", W.ULONG), ("Mod", Q), ("Flags", W.ULONG), ("Value", Q), ("Address", Q), ("Reg", W.ULONG), ("Scope", W.ULONG), ("Tag", W.ULONG), ("NameLen", W.ULONG), ("Max", W.ULONG), ("Name", C.c_char * 512)]
for f, a in [(k.OpenThread, [W.DWORD, W.BOOL, W.DWORD]), (k.SuspendThread, [P]), (k.ResumeThread, [P]), (k.GetThreadContext, [P, P]), (k.CloseHandle, [P]), (k.Thread32First, [P, P]), (k.Thread32Next, [P, P]),
             (d.SymInitialize, [P, C.c_char_p, W.BOOL]), (d.StackWalk64, [W.DWORD, P, P, P, P, P, P, P, P]), (d.SymFromAddr, [P, Q, P, P])]: f.argtypes = a
k.GetThreadDescription.argtypes = [P, P]
pid = int(sys.argv[1]); proc = P(k.OpenProcess(0x1F0FFF, False, pid)); d.SymSetOptions(0x12)
if not d.SymInitialize(proc, None, True): sys.exit("no symbols")
snap, t = P(k.CreateToolhelp32Snapshot(4, 0)), TE(); t.size = C.sizeof(t); more = k.Thread32First(snap, C.byref(t))
while more:
    if t.pid == pid:
        h = P(k.OpenThread(0x5A, False, t.tid)); name = C.c_wchar_p(); k.GetThreadDescription(h, C.byref(name))
        raw = C.create_string_buffer(1232 + 16); ctx = (C.addressof(raw) + 15) & ~15; C.c_uint32.from_address(ctx + 0x30).value = 0x10000B
        k.SuspendThread(h); out = []
        if k.GetThreadContext(h, P(ctx)):
            f = Frame(); f.PC.Offset, f.Stk.Offset, f.Frm.Offset = (Q.from_address(ctx + o).value for o in (0xF8, 0x98, 0xA0)); f.PC.Mode = f.Stk.Mode = f.Frm.Mode = 3
            for _ in range(60):
                if not d.StackWalk64(0x8664, proc, h, C.byref(f), P(ctx), None, C.cast(d.SymFunctionTableAccess64, P), C.cast(d.SymGetModuleBase64, P), None) or not f.PC.Offset: break
                s = Sym(); s.Size, s.Max = 88, 500; off = Q(); out.append(s.Name.decode(errors="replace") if d.SymFromAddr(proc, f.PC.Offset, C.byref(off), C.byref(s)) else hex(f.PC.Offset))
        k.ResumeThread(h); k.CloseHandle(h); print(f"== {t.tid} {name.value or ''}\n   " + "\n   ".join(out))
    more = k.Thread32Next(snap, C.byref(t))
