"""Generate packaged agent assets from their single canonical sources."""

from __future__ import annotations

import argparse
import shutil
import subprocess
from pathlib import Path


def _is_repository_only_skill(skill_file: Path) -> bool:
    if not skill_file.is_file():
        return False
    lines = skill_file.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0].strip() != "---":
        return False
    for line in lines[1:]:
        if line.strip() == "---":
            break
        key, separator, value = line.partition(":")
        if separator and key.strip() == "scope":
            return value.strip().strip("\"'").lower() == "repository"
    return False


def _tracked_source_paths(root: Path) -> set[str] | None:
    if not (root / ".git").exists():
        # Source archives contain only files selected by their archive manifest.
        return None
    result = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        check=True,
        capture_output=True,
    )
    return {path.decode("utf-8") for path in result.stdout.split(b"\0") if path}


def _file_map(root: Path) -> dict[str, Path]:
    required_directories = (".agents/skills", "docs/rules", "docs/templates")
    required_files = ("docs/global/AGENTS.md", "docs/runtime-adapters.md")
    missing = [name for name in required_directories if not (root / name).is_dir()]
    missing.extend(name for name in required_files if not (root / name).is_file())
    if missing:
        raise FileNotFoundError("missing canonical agent guidance sources: " + ", ".join(missing))
    if not any((root / ".agents/skills").rglob("SKILL.md")):
        raise FileNotFoundError("canonical skills directory contains no SKILL.md files")
    tracked_paths = _tracked_source_paths(root)
    result: dict[str, Path] = {}
    source_trees = {
        ".agents/skills": "skills",
        "docs/rules": "docs/rules",
        "docs/templates": "docs/templates",
        "providers/codex/rules": "rules/codex",
    }
    for source_name, target_name in source_trees.items():
        source = root / source_name
        for path in sorted(source.rglob("*")):
            if path.is_file():
                if source_name == ".agents/skills":
                    skill_name = path.relative_to(source).parts[0]
                    if _is_repository_only_skill(source / skill_name / "SKILL.md"):
                        continue
                if source_name == "providers/codex/rules" and path.suffix != ".rules":
                    continue
                source_relative = path.relative_to(root).as_posix()
                if tracked_paths is not None and source_relative not in tracked_paths:
                    raise ValueError(
                        f"canonical package source is not tracked by Git: {source_relative}"
                    )
                result[f"{target_name}/{path.relative_to(source).as_posix()}"] = path

    singles = {
        "global/AGENTS.md": root / "docs/global/AGENTS.md",
        "docs/runtime-adapters.md": root / "docs/runtime-adapters.md",
    }
    for relative, path in singles.items():
        if path.is_file():
            source_relative = path.relative_to(root).as_posix()
            if tracked_paths is not None and source_relative not in tracked_paths:
                raise ValueError(
                    f"canonical package source is not tracked by Git: {source_relative}"
                )
            result[relative] = path
    return result


def sync_assets(root: Path, *, check: bool = False) -> list[str]:
    root = root.resolve()
    assets = (root / "src/general_os/assets").resolve()
    expected = _file_map(root)
    changes: list[str] = []

    for relative, source in expected.items():
        target = (assets / relative).resolve()
        target.relative_to(assets)
        source_bytes = source.read_bytes()
        if target.is_file() and target.read_bytes() == source_bytes:
            continue
        changes.append(f"update {relative}")
        if not check:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)

    generated_roots = (
        "skills",
        "global",
        "docs/rules",
        "docs/templates",
        "docs/runtime-adapters.md",
        "rules/codex",
        "project-kit",
    )
    expected_paths = set(expected)
    for generated_root in generated_roots:
        target_root = assets / generated_root
        candidates = [target_root] if target_root.is_file() else target_root.rglob("*") if target_root.is_dir() else ()
        for target in candidates:
            if not target.is_file():
                continue
            relative = target.relative_to(assets).as_posix()
            if relative in expected_paths:
                continue
            changes.append(f"remove stale generated file {relative}")
            if not check:
                target.unlink()

    return changes


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="report drift without writing")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    changes = sync_assets(root, check=args.check)
    if changes:
        print("\n".join(changes))
        return 1 if args.check else 0
    print("packaged agent assets are synchronized")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
