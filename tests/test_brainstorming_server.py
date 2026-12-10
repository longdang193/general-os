import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).parents[1]
SERVER = ROOT / ".agents/skills/brainstorming/scripts/server.cjs"


def run_node(source: str, host: str | None = None) -> subprocess.CompletedProcess[str]:
    node = shutil.which("node")
    assert node, "Node.js is required for brainstorming server tests"
    env = os.environ.copy()
    if host is None:
        env.pop("BRAINSTORM_HOST", None)
    else:
        env["BRAINSTORM_HOST"] = host
    return subprocess.run(
        [node, "-e", source], cwd=ROOT, env=env, capture_output=True, text=True, check=False
    )


def test_server_accepts_loopback_and_rejects_non_loopback_bind():
    require_server = f"require({str(SERVER)!r})"
    loopback = run_node(require_server, "127.0.0.1")
    exposed = run_node(require_server, "0.0.0.0")

    assert loopback.returncode == 0, loopback.stderr
    assert exposed.returncode != 0
    assert "Only loopback binding is supported" in exposed.stderr
