"""PTY smoke test for the full interactive path. Run with python3 scripts/test-tui.py."""
from contextlib import contextmanager
import fcntl
import json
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
UP = b"\x1b[A"
DOWN = b"\x1b[B"
F1 = b"\x1bOP"
SENTINEL = b"fc-fixture-secret-769"


@contextmanager
def terminal(args, env, cwd, width, height):
    child, fd = pty.fork()
    if not child:
        os.chdir(cwd)
        os.execve(args[0], args, env)
    output = bytearray()

    def resize(cols, rows):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def read_for(seconds, expected=None):
        start = len(output)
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
            if expected and expected in output[start:]:
                return
        assert not expected, (expected, output[-1500:])

    def press(key, expected=None):
        os.write(fd, key)
        read_for(5 if expected else 0.1, expected)

    status = None
    try:
        resize(width, height)
        read_for(5, b"Claude Code")
        yield output, press, resize, read_for
        read_for(2)
        # A PTY can close just before its owner exits, especially with script(1).
        for _ in range(50):
            done, code = os.waitpid(child, os.WNOHANG)
            if done:
                status = os.waitstatus_to_exitcode(code)
                break
            time.sleep(0.01)
        assert status == 0, (status, output[-1500:])
        assert b"MaxListenersExceededWarning" not in output
        assert output.count(b"\x1b[?1049h") == output.count(b"\x1b[?1049l") == 1
    finally:
        if status is None:
            os.kill(child, signal.SIGKILL)
            os.waitpid(child, 0)
        os.close(fd)


def exercise(language, width, height):
    with tempfile.TemporaryDirectory() as home:
        project = Path(home, "project")
        project.mkdir()
        tools = Path(home, "bin")
        tools.mkdir()
        (tools / "node").symlink_to(NODE)
        args = [NODE, "--trace-warnings", str(ROOT / "src/cli.ts"),
                "--agents", "codex", "--scope", "project",
                "--project-items", "language,ai-docs"]
        env = dict(HOME=home, TERM="xterm-256color", SETUP_AI_LANG=language, PATH=str(tools))
        with terminal(args, env, project, width, height) as (output, press, resize, read_for):
            for key in [END, END, b"\t"] + [F1] * 22 + [
                    END, ENTER, b"\t", ENTER, DOWN, b"\x1b[D", ENTER]:
                if key == b"\t":
                    resize(80, 24)
                    read_for(0.06)
                    resize(width, height)
                press(key)
            # A hidden default action must never install while the terminal is too small.
            resize(30, 10)
            read_for(0.15)
            press(ENTER)
            read_for(0.20)
            assert not list(project.iterdir()), "installed from the resize warning"
            resize(width, height)
            read_for(0.15)
            if language == "pl":
                press(b"\x1bOQ")
                assert b"create directory" in output, "F2 left the review text in Polish"
                press(b"\x1bOQ")
            finish = "Zakończ".encode() if language == "pl" else b"Finish"
            press(ENTER, finish)
            # script(1) may swallow SIGWINCH, so verify report resizing on this direct PTY.
            resize(40 if width == 98 else 98, 15 if height == 26 else 26)
            read_for(5, finish)
            press(UP)
            press(ENTER, b"Zamknij" if language == "pl" else b"Close")
            press(ENTER, finish)
            press(ENTER)
        doc = (project / "AGENTS.md").read_text()
        assert "Polish" in doc or "polski" in doc
        assert (project / ".ai/plans").is_dir()
        assert not (Path(home) / ".config/setup-ai").exists()
        print(f"{language} {width}x{height} passed")


def credentials(language, scenario, width, height):
    """Run the actual isolated launcher including its terminal transcript."""
    with tempfile.TemporaryDirectory() as outer:
        sandbox = Path(outer)
        args = ["/bin/bash", str(ROOT / "scripts/test-omp.sh"), "--fixtures"]
        resolve = scenario in ("success", "retry")
        if scenario == "retry":
            args.extend(["--firecrawl-id", "abcdefghijklmnopqrstuvwxyz"])
        args.extend(["--agents", "claude", "--global-items", "firecrawl,claude-no-web-fetch",
                     "--project-items", "ai-docs"])
        env = dict(HOME=outer, TMPDIR=outer, PATH=f"{Path(NODE).parent}:/usr/bin:/bin",
                   TERM="xterm-256color", SETUP_AI_LANG=language, FIRECRAWL_API_KEY="outer-key",
                   CLAUDE_CONFIG_DIR=outer, SETUP_AI_FIRECRAWL_REF="op://outer/ignored/key")
        close = b"Zamknij" if language == "pl" else b"Close"
        finish = "Zakończ".encode() if language == "pl" else b"Finish"
        with terminal(args, env, outer, width, height) as (output, press, _, _):
            root, = sandbox.glob("setup-omp.*")
            home = root / "home"
            press(END)
            press(END)
            press(END, b"opp")
            assert b"FIRECRAWL_API_KEY" in output
            if scenario == "cancel":
                press(END)
                press(ENTER)
            else:
                if resolve:
                    press(ENTER, b"1Password")
                    assert b"UUID" in output and b"op://" not in output
                    if scenario == "success":
                        press(b"zyxwvutsrqponmlkjihgfedcba")
                    press(ENTER, close)
                else:
                    press(DOWN)
                press(ENTER, b"Zainstaluj" if language == "pl" else b"Install")
                assert not (home / ".fixture-reads").exists()
                press(ENTER, finish)
                if scenario == "retry":
                    assert (home / ".fixture-failed").exists()
                    assert not (home / ".claude/settings.json").exists()
                    assert not (home / ".claude/CLAUDE.md").exists()
                    press(UP)
                    press(ENTER, close)
                    press(b"\x1b[6~")
                    press(ENTER, finish)
                    press(F1)
                    press(F1)
                    press(b"\x1b[H")
                    press(ENTER, b"opp")
                    press(ENTER, b"1Password")
                    press(ENTER, close)
                    press(ENTER, finish)
                press(ENTER)
        assert list(sandbox.iterdir()) == [root], "writes escaped the isolated home and project"
        assert SENTINEL not in output and b"op://outer/" not in output
        assert not (home / ".fixture-leak").exists(), "credential in CLI arguments or environment"
        log = (root / "session.log").read_bytes()
        assert log and SENTINEL not in log and b"MaxListenersExceededWarning" not in log
        config = home / ".claude.json"
        for path in root.rglob("*"):
            if path != config and not path.is_symlink() and path.is_file():
                assert SENTINEL not in path.read_bytes(), path
        assert (root / "project/.ai/plans").is_dir() == (scenario != "cancel")
        reads = home / ".fixture-reads"
        if resolve:
            assert len(reads.read_text().splitlines()) == (2 if scenario == "retry" else 1)
            server = json.loads(config.read_text())["mcpServers"]["firecrawl"]
            assert server["headers"]["Authorization"] == "Bearer " + SENTINEL.decode()
            settings = json.loads((home / ".claude/settings.json").read_text())
            assert settings["env"]["CLAUDE_CODE_DISABLE_WEB_FETCH"] == "1"
            assert "firecrawl" in (home / ".claude/CLAUDE.md").read_text()
        else:
            assert not reads.exists() and not config.exists() and not (home / ".claude").exists()
        print(f"{language} {width}x{height} {scenario} passed")


if __name__ == "__main__":
    from shutil import which
    NODE = which("node")
    assert NODE, "node is required"
    exercise("pl", 98, 26)
    exercise("en", 40, 15)
    credentials("en", "cancel", 98, 26)
    credentials("pl", "skip", 40, 15)
    credentials("en", "success", 40, 15)
    credentials("en", "retry", 98, 26)
    credentials("pl", "retry", 40, 15)
