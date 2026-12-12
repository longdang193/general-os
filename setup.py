"""Run the guidance asset sync before creating distributable packages."""

from __future__ import annotations

import runpy
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py
from setuptools.command.sdist import sdist


ROOT = Path(__file__).resolve().parent


def sync_sources() -> None:
    if not (ROOT / ".agents/skills").is_dir():
        return  # Source distributions already contain generated package assets.
    namespace = runpy.run_path(str(ROOT / "scripts/sync_agent_adapters.py"))
    namespace["sync_assets"](ROOT)


class BuildPy(build_py):
    def run(self) -> None:
        sync_sources()
        super().run()


class SourceDistribution(sdist):
    def run(self) -> None:
        sync_sources()
        super().run()


setup(cmdclass={"build_py": BuildPy, "sdist": SourceDistribution})
