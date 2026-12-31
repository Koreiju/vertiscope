"""One Python kernel per note, as subprocesses the sidecar owns.

`NOTEBOOK_PANEL_DESIGN` §4: *"variables shared between cells in one note but
isolated from other notes"*. So the unit is the NOTE, not the vault and not the
cell — a note is what a reader thinks in, and it makes a kernel's lifetime match
a leaf's.

**Why the sidecar owns these and not the plugin.** The plugin is a renderer
inside Electron; spawning and reaping OS processes from there means the
processes outlive a pane, a reload leaks them, and there is no single place that
knows what is running. The sidecar is already the one long-lived process that
holds the workspace, it already has a gate for the dangerous route (`enact`),
and it already answers only on loopback. Adding one more gated capability there
is one door to reason about instead of two.

**It is off by default and the gate is on the SERVER.** Executing code from a
note is a larger capability than anything else here -- `enact` presses a button
in a browser, this runs arbitrary Python with the sidecar's own privileges. The
flag lives on the server for the same reason `enact`'s does: a plugin setting is
a client asserting something about itself, and the client is a page renderer in
an app the user installs plugins into. `POST /kernel` without `--kernel` answers
403 and says which, so a caller can tell refused from unavailable.

**A cell cannot hang the kernel forever.** Every request carries a deadline. On
a timeout the subprocess is killed rather than left running, because the reply
it would eventually send would arrive out of band and be read as the answer to
some LATER cell -- a wrong answer attributed to the wrong code, which is worse
than a slow one. The note's next request starts a fresh kernel, and the reply
says the state was lost.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
import contextlib
import time
from pathlib import Path
from typing import Dict, Optional

#: Matches `_kernel_driver._MARK`. A reply is only a reply if it carries this.
_MARK = "\x1fDOMVEC\x1f"

#: Where the driver lives, by path rather than by `-m`. `-m` needs the package
#: importable in the child's working directory, which is the sidecar's cwd and
#: not ours to assume.
_DRIVER = Path(__file__).resolve().parent / "_kernel_driver.py"

#: Seconds a single cell may run before its kernel is killed. Generous, because
#: a real cell reads a file or fits a model; finite, because an accidental
#: `while True` must not need a process manager to recover from.
DEFAULT_TIMEOUT = 60.0

#: Kernels held open at once. A vault can have thousands of notes and each
#: kernel is a Python process; without a cap, a reader clicking through notes
#: accumulates interpreters until the machine swaps. The least recently used is
#: retired, which loses that note's variables -- said in the reply rather than
#: hidden, because silently-empty state reads as a bug in the user's code.
MAX_KERNELS = 8


class KernelError(RuntimeError):
    """A kernel could not be started, or died in a way the caller must hear."""


class _Kernel:
    """One subprocess and the lock that serialises access to it."""

    def __init__(self, note: str) -> None:
        self.note = note
        self.lock = threading.Lock()
        self.started = time.time()
        self.last_used = self.started
        self.executions = 0
        try:
            self.proc = subprocess.Popen(
                [sys.executable, "-u", str(_DRIVER)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace",
                # No shell, and no inherited window on Windows: a kernel that
                # flashed a console per note would be unusable.
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            raise KernelError(f"could not start a kernel: {exc}") from exc

    @property
    def alive(self) -> bool:
        return self.proc.poll() is None

    def _reap(self) -> None:
        """Close the pipes, whatever state the process is in.

        A killed subprocess leaves its `TextIOWrapper`s to be finalised by the
        garbage collector, which tries to flush a pipe whose other end is gone
        and raises `OSError: [Errno 22]` from inside `__del__`. Python prints
        that as "Exception ignored in:" with a traceback pointing at whatever
        line happened to trigger the collection -- so a timeout in one cell
        surfaced as a scary unrelated error somewhere else entirely. Closing
        them here makes the failure the one that actually happened.
        """
        for pipe in (self.proc.stdin, self.proc.stdout):
            try:
                if pipe is not None:
                    pipe.close()
            except Exception:                   # noqa: BLE001
                pass

    def kill(self) -> None:
        """End it now and release the pipes."""
        try:
            self.proc.kill()
        except Exception:                       # noqa: BLE001
            pass
        self._reap()

    def close(self) -> None:
        """Ask, then insist. A driver blocked in `exec` will not read stdin."""
        if not self.alive:
            self._reap()
            return
        try:
            self.proc.stdin.write(json.dumps({"op": "shutdown"}) + "\n")
            self.proc.stdin.flush()
            self.proc.wait(timeout=2)
            self._reap()
        except Exception:                       # noqa: BLE001
            self.kill()

    def run(self, code: str, timeout: float) -> dict:
        """Execute one cell. Raises `KernelError` if the kernel is unusable."""
        if not self.alive:
            raise KernelError("kernel exited")
        deadline = time.time() + timeout
        try:
            self.proc.stdin.write(json.dumps({"code": code}) + "\n")
            self.proc.stdin.flush()
        except Exception as exc:                # noqa: BLE001
            raise KernelError(f"kernel stopped accepting input: {exc}") from exc

        # The deadline is enforced by a WATCHDOG, not by checking the clock
        # between reads.
        #
        # `readline()` on a pipe blocks until a line arrives, so a `while True:
        # pass` cell produces exactly one read that never returns and a
        # deadline test that never runs again. Measured: the first version hung
        # indefinitely on precisely that cell, with a 2s timeout set.
        #
        # `select` is not an option -- it does not accept pipes on Windows. A
        # reader thread plus a queue would work, and is a thread per cell.
        # Killing the process is both simpler and the thing we actually want:
        # the cell has to die anyway, and killing it makes `readline` return ""
        # on EOF, which the loop below already understands.
        # TWO events, not one. `done` is ours and means "stand down"; `killed`
        # is the watchdog's and means "I ended it". One event for both cannot
        # tell a timeout's EOF from a cell that called `os._exit`, and it leaves
        # a race where a reply arriving as the alarm expires gets its healthy
        # kernel killed anyway.
        done = threading.Event()
        killed = threading.Event()

        def _watchdog() -> None:
            if done.wait(max(0.0, deadline - time.time())):
                return                          # finished in time; stand down
            killed.set()
            try:
                self.proc.kill()
            except Exception:                   # noqa: BLE001
                pass

        alarm = threading.Thread(target=_watchdog, daemon=True)
        alarm.start()
        try:
            # Read until a MARKED line. Unmarked lines are a cell writing to
            # the real stdout past the redirect; they are noise, not protocol,
            # and dropping them is what keeps such a cell from killing the
            # kernel.
            while True:
                line = self.proc.stdout.readline()
                if line == "":
                    # EOF. Either the watchdog killed it, or the cell exited
                    # the interpreter. Those need different messages: one is a
                    # timeout the caller can retry, the other is a dead kernel.
                    if killed.is_set():
                        raise TimeoutError(f"cell exceeded {timeout:g}s")
                    raise KernelError("kernel closed its output")
                if line.startswith(_MARK):
                    self.executions += 1
                    self.last_used = time.time()
                    return json.loads(line[len(_MARK):])
        finally:
            # Wakes the watchdog whether we succeeded or raised, so a finished
            # cell does not have its kernel killed moments later by an alarm
            # nobody cancelled.
            done.set()


#: Planted (P-N1): the plain subprocess kernel even where Jupyter is installed.
PLANT_SUBPROCESS_KERNEL = [False]
#: Planted (G-408): the iopub pump drops comm traffic -- the log stays empty.
PLANT_NO_COMM_READER = [False]

_ANSI = __import__("re").compile(r"\x1b\[[0-9;]*m")
#: The notebook's objects by the class their frames name.
_CALLED = {"_Scope": "world", "_World": "world", "_Ego": "ego", "_Web": "web", "_Library": "model", "_GymBrowser": "browser", "_WebBrowser": "browser", "_Notes": "notes", "_Tools": "Tools"}


def _readout(shown) -> "str | None":
    """All a cell showed, in order, as markdown: page elements as they are, printed text in a fence (312 e).
    None when it showed no element: plain text stays plain."""
    if not any(md for md, _ in shown):
        return None
    out: list = []
    for md, words in shown:
        if out and out[-1][0] == md is False:
            out[-1][1] += words
        else:
            out.append([md, words])
    ticks = "`" * max([4] + [len(r) + 1 for _, w in out for r in re.findall("`+", w)])
    return "\n\n".join(w.strip("\n") if md else "%stext\n%s\n%s" % (ticks, w.rstrip("\n"), ticks)
                       for md, w in out if w.strip())


def short_error(full: str, ename: str = "", evalue: str = "") -> str:
    """A cell's error in at most five lines (PLUGIN_GOAL 311 b, d): the reader's line, the call it failed in, one
    thing to try, how to open all of it, and the message last, where Python puts it. An error that is short already is left alone."""
    import re
    if len(full.strip().splitlines()) <= 8:
        return full
    out, own, ours = [], "", False
    at = re.search(r"^-+> (\d+) ?(.*)$", full, re.M)
    if at:
        out.append("line %s: %s" % (at.group(1), at.group(2).strip()[:120]))
    frames = re.findall(r"^File (.+?):\d+, in ([\w.<>]+)", full, re.M)
    for path, name in frames:
        if re.search(r"[\\/]domvec[\\/](fence_api|obsidian)", path):
            cls, _, call = name.rpartition(".")
            ours = True
            if not call.startswith("_"):   # its inner parts are nobody's business
                own = (_CALLED.get(cls, cls) + "." if cls else "") + call
                out.append("in " + own)
            break
    said = " ".join((evalue or "").split())[:200]
    if own and ename != "KeyboardInterrupt":
        out.append("try: help(%s)" % own)
    elif ename != "KeyboardInterrupt" and not ours:
        pkg = next((m.group(1) for p, _ in frames for m in [re.search(r"site-packages[\\/](\w+)", p)] if m), "")
        words = re.sub(r"[\"'\\]", " ", "%s %s %s" % (pkg or "python", ename, said[:80]))
        out.append('try: world.web("%s site:%s")' % (" ".join(words.split()), "github.com" if pkg else "stackoverflow.com"))
    out.append("open: %tb")
    return "\n".join(out + ["%s: %s" % (ename, said)])


def jupyter_available() -> bool:
    try:
        import jupyter_client  # noqa: F401
        import ipykernel  # noqa: F401
    except ImportError:
        return False
    return True


#: Run once in every new kernel. On Windows a stop reached a cell only between two steps of Python: one asleep, or waiting for a page
#: or a model, went on to the end of its wait (seen live 2026-12-29: 20 s). Now a stop is a true signal, which ends a sleep, and an
#: answer from the network is waited for in turns of 0.2 s, whichever library asks.
STOPPABLE = """
def _stoppable():
    import signal, sys
    if sys.platform != "win32":
        return
    import select, socket, threading, time
    import ipykernel.parentpoller as poller
    poller.interrupt_main = lambda: signal.raise_signal(signal.SIGINT)
    read = socket.SocketIO.readinto
    def readinto(self, b):
        s = self._sock
        most = s.gettimeout()
        if most != 0 and threading.current_thread() is threading.main_thread() and not getattr(s, "pending", int)():
            end = time.monotonic() + (most or 1e9)
            while not select.select([s], [], [], 0.2)[0]:
                if time.monotonic() > end:
                    self._timeout_occurred = True
                    raise TimeoutError("timed out")
        return read(self, b)
    socket.SocketIO.readinto = readinto
_stoppable(); del _stoppable
"""


class _JupyterKernel:
    """One REAL Jupyter kernel (P-N1; PLUGIN_GOAL item 49, 2026-11-01: "Yes,
    install them"), driven over the Jupyter messaging protocol by
    `jupyter_client` -- the same kernel a Jupyter notebook runs, so `%magics`,
    rich `repr`s and any installed kernelspec work. The same face as `_Kernel`
    (`run`, `alive`, `close`, `kill`), the same reply: stdout, stderr, the
    trailing expression's `text/plain` value, the traceback, the execution
    count. Loopback TCP, as `jupyter_client` uses on Windows."""

    def __init__(self, note: str, kernel_name: str = "python3") -> None:
        from jupyter_client import KernelManager
        self.note = note
        self.lock = threading.Lock()
        self.started = time.time()
        self.last_used = self.started
        self.executions = 0
        self.kernel_name = kernel_name
        try:
            self.km = KernelManager(kernel_name=kernel_name)
            # The repo on the kernel's path by ABSOLUTE path (2026-12-12): reaching
            # `domvec` through the inherited cwd broke as soon as a cell moved into the
            # vault (VAULT_DONE), and the next boot found no API at all -- 'world' is
            # not defined, No module named 'domvec.fence_api'.
            import os as _os
            _env = dict(_os.environ)
            _root = str(Path(__file__).resolve().parents[2])
            _env["PYTHONPATH"] = _os.pathsep.join(x for x in (_root, _env.get("PYTHONPATH", "")) if x)
            self.km.start_kernel(env=_env)
            self.kc = self.km.client()
            self.kc.start_channels()
            self.kc.wait_for_ready(timeout=60)
            if kernel_name == "python3":
                self.kc.execute(STOPPABLE, silent=True, store_history=False)
        except Exception as exc:                # noqa: BLE001
            raise KernelError(f"could not start the {kernel_name} Jupyter kernel: {exc}") from exc
        # G-408, the comm bridge (spec 13e): ONE reader of iopub, always on.
        # A run's own messages go to `_iq`; comm traffic (a live object's
        # open, state deltas, close) goes to a numbered log the plugin
        # long-polls, whether or not a cell is running.
        import queue as _queue
        self._iq: "_queue.Queue" = _queue.Queue()
        self.comm_log: list = []
        self.comm_seq = 0
        self._comm_cv = threading.Condition()
        self._stopping = False
        self._pump = threading.Thread(target=self._pump_iopub, daemon=True)
        self._pump.start()

    def _pump_iopub(self) -> None:
        import queue as _queue
        while not self._stopping:
            try:
                m = self.kc.get_iopub_msg(timeout=0.5)
            except _queue.Empty:
                continue
            except Exception:                   # noqa: BLE001
                if self._stopping:
                    return
                time.sleep(0.2)
                continue
            kind = m.get("msg_type", "")
            if kind in ("comm_open", "comm_msg", "comm_close"):
                if PLANT_NO_COMM_READER[0]:
                    continue
                c = m.get("content") or {}
                with self._comm_cv:
                    self.comm_seq += 1
                    self.comm_log.append({"seq": self.comm_seq, "type": kind,
                                          "comm_id": c.get("comm_id"),
                                          "target": c.get("target_name"),
                                          "data": c.get("data")})
                    del self.comm_log[:-500]
                    self._comm_cv.notify_all()
            else:
                self._iq.put(m)

    def comm_since(self, since: int, wait: float) -> dict:
        """Comm traffic after `since`, waiting up to `wait` s for some."""
        with self._comm_cv:
            if self.comm_seq <= since and wait > 0:
                self._comm_cv.wait(timeout=wait)
            return {"seq": self.comm_seq,
                    "messages": [x for x in self.comm_log if x["seq"] > since]}

    def comm_send(self, comm_id: str, data: dict) -> None:
        """A `comm_msg` from the plugin to the kernel, on the shell channel."""
        msg = self.kc.session.msg("comm_msg", {"comm_id": comm_id, "data": data})
        self.kc.shell_channel.send(msg)

    @property
    def alive(self) -> bool:
        try:
            return bool(self.km.is_alive())
        except Exception:                       # noqa: BLE001
            return False

    def _stop_client(self) -> None:
        self._stopping = True
        try:
            self.kc.stop_channels()
        except Exception:                       # noqa: BLE001
            pass

    def kill(self) -> None:
        self._stop_client()
        try:
            self.km.shutdown_kernel(now=True)
        except Exception:                       # noqa: BLE001
            pass

    def close(self) -> None:
        self._stop_client()
        try:
            self.km.shutdown_kernel(now=False)
        except Exception:                       # noqa: BLE001
            self.kill()

    @contextlib.contextmanager
    def waits(self, most: float):
        """What is done inside is another notebook's time, not the running cell's."""
        t0 = time.time()
        self.deadline += most
        try:
            yield
        finally:
            self.deadline -= most - (time.time() - t0)

    def _stands_still(self, msg_id: str, most: float = 4.0) -> bool:
        """Has the interrupted cell ended? One that will not is the caller's to kill."""
        import queue
        end = time.time() + most
        while time.time() < end:
            try:
                m = self._iq.get(timeout=max(0.05, end - time.time()))
            except queue.Empty:
                return False
            if m.get("parent_header", {}).get("msg_id") == msg_id and m["msg_type"] == "status" and m["content"].get("execution_state") == "idle":
                return True
        return False

    def run(self, code: str, timeout: float, history: bool = True) -> dict:
        if not self.alive:
            raise KernelError("kernel exited")
        import queue
        self.deadline = time.time() + timeout   # moved on while another notebook it called works (`waits`)
        while True:                             # what arrived between runs
            try:
                self._iq.get_nowait()
            except queue.Empty:
                break
        msg_id = self.kc.execute(code, store_history=history, allow_stdin=False)
        out, err, value, error = [], [], None, None
        shown = []                              # (is it markdown, words), in the order they came
        try:
            while True:
                left = self.deadline - time.time()
                if left <= 0:
                    raise queue.Empty
                try:
                    m = self._iq.get(timeout=left)
                except queue.Empty:
                    continue                    # the clock may have been moved on meanwhile
                if m.get("parent_header", {}).get("msg_id") != msg_id:
                    continue
                kind, c = m["msg_type"], m["content"]
                if kind == "stream":
                    (err if c.get("name") == "stderr" else out).append(c.get("text", ""))
                    if c.get("name") != "stderr":
                        shown.append((False, c.get("text", "")))
                elif kind in ("execute_result", "display_data"):
                    text, md = ((c.get("data") or {}).get(k) for k in ("text/plain", "text/markdown"))
                    if kind == "execute_result":
                        value = text
                    elif text:
                        out.append(text + "\n")
                    if md or (text and kind == "display_data"):
                        shown.append((bool(md), md or text + "\n"))
                elif kind == "error":
                    full = _ANSI.sub("", "\n".join(c.get("traceback") or [])) or f"{c.get('ename')}: {c.get('evalue')}"
                    # `%tb` opens the last error in full: the short form is a way in, never the only one (311 d)
                    error = full if code.strip().startswith("%tb") else short_error(full, str(c.get("ename") or ""), str(c.get("evalue") or ""))
                elif kind == "status" and c.get("execution_state") == "idle":
                    break
            # The shell reply to THIS request: the startup's kernel_info reply
            # is on the same channel, so replies are matched by id.
            count = None
            while time.time() < self.deadline:
                r = self.kc.get_shell_msg(timeout=max(0.1, self.deadline - time.time()))
                if r.get("parent_header", {}).get("msg_id") == msg_id:
                    count = r["content"].get("execution_count")
                    break
        except queue.Empty:
            try:
                self.km.interrupt_kernel()
            except Exception:                   # noqa: BLE001
                pass
            if not self._stands_still(msg_id):
                raise TimeoutError(f"cell exceeded {timeout:g}s")
            # stopped, as the reader's own stop does (276): one slow cell does not cost what all the others made (333)
            count, error = None, f"TimeoutError: cell exceeded {timeout:g}s and was stopped. What the cells before it made is kept."
        self.executions += 1
        self.last_used = time.time()
        return {"ok": error is None, "stdout": "".join(out), "stderr": "".join(err),
                "value": value, "markdown": _readout(shown), "error": error, "count": count or self.executions, "jupyter": self.kernel_name}


class KernelPool:
    """Per-note kernels, capped and reaped.

    Thread-safe because the sidecar is a `ThreadingHTTPServer`: two notes can be
    running cells at once, and two cells of ONE note must not be, which is what
    each kernel's own lock is for.
    """

    def __init__(self, *, timeout: float = DEFAULT_TIMEOUT,
                 max_kernels: int = MAX_KERNELS) -> None:
        self.timeout = timeout
        self.max_kernels = max_kernels
        self._kernels: Dict[str, _Kernel] = {}
        self._guard = threading.Lock()

    # -- lifetime ---------------------------------------------------------
    def _evict_if_needed(self) -> Optional[str]:
        """Retire the least recently used kernel. Returns whose, if any."""
        if len(self._kernels) < self.max_kernels:
            return None
        oldest = min(self._kernels.values(), key=lambda k: k.last_used)
        self._kernels.pop(oldest.note, None)
        oldest.close()
        return oldest.note

    def shutdown(self) -> None:
        with self._guard:
            for kernel in list(self._kernels.values()):
                kernel.close()
            self._kernels.clear()

    def status(self) -> dict:
        with self._guard:
            return {
                "kernels": [
                    {"note": k.note, "alive": k.alive,
                     "executions": k.executions,
                     "age_s": round(time.time() - k.started, 1)}
                    for k in self._kernels.values()
                ],
                "max_kernels": self.max_kernels,
                "timeout_s": self.timeout,
            }

    def comm(self, note: str, since: int = 0, wait: float = 0.0,
             send: Optional[dict] = None) -> dict:
        """G-408: a note's kernel's comm log after `since` (long-polled up to
        `wait` s), or, with `send` ({comm_id, data}), a message to it."""
        with self._guard:
            kernel = self._kernels.get(note)
        if kernel is None or not hasattr(kernel, "comm_since"):
            return {"error": "no Jupyter kernel for this note", "seq": 0, "messages": []}
        if send:
            kernel.comm_send(str(send.get("comm_id") or ""), send.get("data") or {})
            return {"sent": True}
        return kernel.comm_since(int(since), max(0.0, min(float(wait), 25.0)))

    def interrupt(self, note: str) -> bool:
        """276 (stop): interrupt the cell running in a note's kernel, KEEPING its state --
        a restart would lose every variable the notebook built. False when none."""
        with self._guard:
            kernel = self._kernels.get(note)
        km = getattr(kernel, "km", None)
        if km is None:
            return False
        km.interrupt_kernel()
        return True

    def restart(self, note: str) -> bool:
        """Drop a note's kernel. The next run starts a fresh one."""
        with self._guard:
            kernel = self._kernels.pop(note, None)
        if kernel is None:
            return False
        kernel.close()
        return True

    # -- execution --------------------------------------------------------
    @staticmethod
    def _aside(kernel, code: str) -> None:
        """A step of our own beside a cell: no count, and never the cell's failure."""
        kernel.run("import domvec.fence_api as _dfa; " + code, 10, **({"history": False} if hasattr(kernel, "kc") else {}))

    def peek(self, note: str, code: str, timeout: float = 1.5, place: Optional[dict] = None) -> Optional[dict]:
        """Ask a note's kernel something while the reader types (320, 12): never starts one, waits 0.3 s at most (behind
        a short question of the app's own, not behind a cell), leaves the cell count alone, and one that takes too long is given up without losing the note's state."""
        with self._guard:
            kernel = self._kernels.get(note)
        if kernel is None or not kernel.alive or not hasattr(kernel, "kc") or not kernel.lock.acquire(timeout=0.3):
            return None
        used = kernel.last_used, kernel.executions
        try:
            if place:
                self._aside(kernel, "_dfa._stand(%r)" % place["seen"])
            got = kernel.run(code, timeout, history=False)
            return got if time.time() < kernel.deadline else None   # stopped at its limit: given up
        except (TimeoutError, KernelError):
            try:
                kernel.run("0", 5, history=False)  # takes up the interrupt, so that the reader's next cell does not
            except (TimeoutError, KernelError):
                pass
            return None
        finally:
            kernel.last_used, kernel.executions = used
            kernel.lock.release()

    def run(self, note: str, code: str, place: Optional[dict] = None) -> dict:
        """Run `code` in `note`'s kernel, starting or replacing it as needed. `place` (`dataflow.place`): where the cell stands,
        so that it reads what the cells above it made (324 e)."""
        evicted = None
        fresh = False
        with self._guard:
            kernel = self._kernels.get(note)
            if kernel is not None and not kernel.alive:
                # It died between requests -- a cell called os._exit, or it was
                # killed from outside. Replace it and SAY the state is gone.
                self._kernels.pop(note, None)
                kernel = None
            if kernel is None:
                evicted = self._evict_if_needed()
                # A real Jupyter kernel where Jupyter is installed (P-N1); the
                # subprocess when it is not, or when a Jupyter kernel cannot
                # start -- said in the reply, never silently.
                kernel = None
                if jupyter_available() and not PLANT_SUBPROCESS_KERNEL[0]:
                    try:
                        kernel = _JupyterKernel(note)
                    except KernelError:
                        kernel = None
                if kernel is None:
                    kernel = _Kernel(note)
                self._kernels[note] = kernel
                fresh = True

        # Outside the pool guard: a long cell in one note must not block
        # another note from starting. Inside the KERNEL's lock: two cells of one
        # note share a namespace, so running them concurrently would interleave
        # writes to it.
        with kernel.lock:
            try:
                if place:
                    self._aside(kernel, "_dfa._stand(%r, %r)" % (place["seen"], place["defs"]))
                reply = kernel.run(code, self.timeout)
                if place:
                    self._aside(kernel, "_dfa._made(%r, %r, %r)" % (place["key"], place["under"], place["defs"]))
            except TimeoutError as exc:
                # Kill rather than abandon. A reply that arrives after we have
                # stopped waiting would be read as the answer to a later cell.
                with self._guard:
                    self._kernels.pop(note, None)
                # `kill`, not `close`: the watchdog has already killed it, and
                # `close` would try to write a shutdown line down a dead pipe.
                kernel.kill()
                return {"ok": False, "stdout": "", "stderr": "", "value": None,
                        "error": f"TimeoutError: {exc}", "count": 0,
                        "kernel": "killed on timeout; state lost"}
            except KernelError as exc:
                with self._guard:
                    self._kernels.pop(note, None)
                kernel.kill()
                return {"ok": False, "stdout": "", "stderr": "", "value": None,
                        "error": f"KernelError: {exc}", "count": 0,
                        "kernel": "died; state lost"}

        if fresh:
            reply["kernel"] = "started"
        if evicted:
            # Named, because the reader whose variables just vanished is not the
            # reader who caused it.
            reply["evicted"] = evicted
        return reply
