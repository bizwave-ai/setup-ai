"""PTY smoke test for the full interactive path. Run with python3 scripts/test-tui.py."""
import fcntl
import os
from pathlib import Path
import pty
import select
import signal
import struct
import tempfile
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
END = b"\x1b[F"
ENTER = b"\r"


def exercise(language, width, height):
    with tempfile.TemporaryDirectory() as home:
        project = Path(home, "project")
        project.mkdir()
        tools = Path(home, "bin")
        tools.mkdir()
        (tools / "node").symlink_to(NODE)
        child, fd = pty.fork()
        if not child:
            os.chdir(project)
            args = ["node", "--trace-warnings", str(ROOT / "src/cli.ts"),
                    "--agents", "codex", "--scope", "project",
                    "--project-items", "language,ai-docs"]
            os.execve(NODE, args, dict(HOME=home, TERM="xterm-256color",
                                       SETUP_AI_LANG=language, PATH=str(tools)))
        output = bytearray()

        def resize(cols, rows):
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

        def read_for(seconds):
            deadline = time.monotonic() + seconds
            while time.monotonic() < deadline and select.select(
                    [fd], [], [], max(0, deadline - time.monotonic()))[0]:
                try:
                    data = os.read(fd, 65536)
                except OSError:
                    break
                if not data:
                    break
                output.extend(data)

        status = None
        try:
            resize(width, height)
            read_for(0.65)
            for key in [END, END, b"\t"] + [b"\x1bOP"] * 22 + [
                    END, ENTER, b"\t", ENTER, b"\x1b[B", b"\x1b[D", ENTER]:
                if key == b"\t":
                    resize(80, 24)
                    read_for(0.06)
                    resize(width, height)
                os.write(fd, key)
                read_for(0.10)
            # A hidden default action must never install while the terminal is too small.
            resize(30, 10)
            read_for(0.15)
            os.write(fd, ENTER)
            read_for(0.20)
            assert not list(project.iterdir()), "installed from the resize warning"
            resize(width, height)
            read_for(0.15)
            if language == "pl":
                os.write(fd, b"\x1bOQ")
                read_for(0.15)
                assert b"create directory" in output, "F2 left the review text in Polish"
            os.write(fd, ENTER)
            read_for(0.30)
            os.write(fd, ENTER)
            read_for(0.4)
            time.sleep(0.1)
            done, code = os.waitpid(child, os.WNOHANG)
            if done:
                status = os.waitstatus_to_exitcode(code)
            assert status == 0, (status, output[-1500:])
            assert b"MaxListenersExceededWarning" not in output
            assert output.count(b"\x1b[?1049h") == output.count(b"\x1b[?1049l") == 1
            doc = (project / "AGENTS.md").read_text()
            assert "Polish" in doc or "polski" in doc
            assert (project / ".ai/plans").is_dir()
            assert not (Path(home) / ".config/setup-ai").exists()
            print(f"{language} {width}x{height} passed")
        finally:
            if status is None:
                os.kill(child, signal.SIGKILL)
                os.waitpid(child, 0)
            os.close(fd)


if __name__ == "__main__":
    from shutil import which
    NODE = which("node")
    assert NODE, "node is required"
    exercise("pl", 98, 26)
    exercise("en", 40, 15)
