import errno
import json
import os
from pathlib import Path

import pytest

from general_os import deployment
from general_os.deployment import DeploymentError, deploy


def make_source(root: Path) -> None:
    files = {
        "skills/demo/SKILL.md": "---\nname: demo\ndescription: Use when testing.\n---\nSee [`docs/rules/example.md`](docs/rules/example.md), [`docs/templates/example.md`](docs/templates/example.md), and [`docs/runtime-adapters.md`](docs/runtime-adapters.md).\n",
        "skills/demo/scripts/helper.txt": "complete skill directory\n",
        "docs/rules/example.md": "shared rule\n",
        "docs/templates/example.md": "shared template\n",
        "docs/runtime-adapters.md": "adapter boundary\n",
        "rules/codex/default.rules": 'prefix_rule(pattern=["git", "status"], decision="allow")\n',
        "global/AGENTS.md": "# Global instructions\n",
        "AGENTS.md": "project guidance\n",
        "agents/high.toml": 'name = "high"\n',
        "agents/low.toml": 'name = "low"\n',
        "agents/normal.toml": 'name = "normal"\n',
        "agents/review.toml": 'name = "review"\ninstructions = "Review assigned work."\n',
        "agents/ui.toml": 'name = "ui"\ninstructions = "Review visual and accessibility behavior."\n',
        "agents/xhigh.toml": 'name = "xhigh"\n',
        "repo_config/runtime-policy.toml": "[runtime]\nnative_subagents_enabled = true\n",
        "state/coordination.json": '{"version": 1, "goal": "test", "tasks": []}\n',
    }
    for relative, content in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")


def run_apply(source: Path, project: Path, home: Path, **kwargs):
    # Keep the consumer path in the helper so tests can prove deployment never
    # mutates repository-local guidance or project files.
    return deploy(source_root=source, home=home, **kwargs)


def test_first_install_copies_shared_assets_without_seeding_consumer_files(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)

    code, report = run_apply(source, project, home)

    assert code == 0
    assert report["status"] == "applied"
    central = home / ".agents"
    skills = home / ".agents" / "skills"
    installed = (skills / "demo/SKILL.md").read_text(encoding="utf-8")
    assert "See [`docs/rules/example.md`]" in installed
    assert "See [`docs/templates/example.md`]" in installed
    assert (skills / "demo/scripts/helper.txt").exists()
    assert str(central / "docs" / "rules" / "example.md").replace("\\", "/") in installed
    assert str(central / "docs" / "templates" / "example.md").replace("\\", "/") in installed
    assert str(central / "docs" / "runtime-adapters.md").replace("\\", "/") in installed
    assert (home / ".codex/AGENTS.md").read_text(encoding="utf-8") == "# Global instructions\n"
    assert (home / ".codex/rules/default.rules").read_text(encoding="utf-8") == (
        'prefix_rule(pattern=["git", "status"], decision="allow")\n'
    )
    assert not (project / "AGENTS.md").exists()
    assert not (project / "repo_config").exists()
    assert (central / "managed.json").is_file()
    lock = json.loads((central / "managed.json").read_text(encoding="utf-8"))
    assert report["manifest_digest"] == lock["manifest_digest"]

    check_code, check_report = run_apply(source, project, home, check=True)
    assert check_code == 0
    assert check_report["status"] == "healthy"


def test_dry_run_does_not_write(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)

    code, report = run_apply(source, project, home, dry_run=True)

    assert code == 0
    assert report["status"] == "dry-run"
    assert not (home / ".agents" / "managed.json").exists()
    assert not (project / "repo_config").exists()


def test_central_only_deploy_does_not_mutate_project(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    (project / "AGENTS.md").write_text("local project guidance\n", encoding="utf-8")

    code, report = deploy(source_root=source, home=home)

    assert code == 0
    assert report["repo_root"] is None
    assert (project / "AGENTS.md").read_text(encoding="utf-8") == "local project guidance\n"
    assert not (project / "repo_config").exists()
    assert (home / ".agents/managed.json").exists()


def test_central_deploy_preserves_unrelated_shared_skills(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)
    unrelated = home / ".agents/skills/unrelated/SKILL.md"
    unrelated.parent.mkdir(parents=True)
    unrelated.write_text("user-owned skill\n", encoding="utf-8")

    code, _ = deploy(source_root=source, home=home)

    assert code == 0
    assert unrelated.read_text(encoding="utf-8") == "user-owned skill\n"
    assert (home / ".agents/skills/demo/SKILL.md").exists()


def test_consumer_repository_targets_and_adoption_are_rejected(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    local_agents = project / "AGENTS.md"
    local_agents.write_text("consumer-owned guidance\n", encoding="utf-8")

    with pytest.raises(DeploymentError, match="Project Kit adoption is deprecated"):
        deploy(project, source_root=source, home=home)
    with pytest.raises(DeploymentError, match="Project Kit adoption is deprecated"):
        deploy(source_root=source, home=home, adopt=True)

    assert local_agents.read_text(encoding="utf-8") == "consumer-owned guidance\n"
    assert not (project / "repo_config").exists()
    assert not (home / ".agents/managed.json").exists()

def test_shared_skill_updates_and_conflicts_are_checked_at_runtime_discovery_path(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)
    deploy(source_root=source, home=home)

    skill = source / "skills/demo/SKILL.md"
    skill.write_text("updated\n", encoding="utf-8")
    code, report = deploy(source_root=source, home=home)
    assert code == 0
    assert (home / ".agents/skills/demo/SKILL.md").read_text(encoding="utf-8") == "updated\n"
    assert any(item["kind"] == "update" and item["path"] == "skills/demo/SKILL.md" for item in report["actions"])

    destination = home / ".agents/skills/demo/SKILL.md"
    destination.write_text("local change\n", encoding="utf-8")
    skill.write_text("upstream change\n", encoding="utf-8")
    code, report = deploy(source_root=source, home=home, check=True)
    assert code == 1
    assert report["status"] == "drift"
    assert destination.read_text(encoding="utf-8") == "local change\n"
    assert any(item["kind"] == "preserve" and item["path"] == "skills/demo/SKILL.md" for item in report["actions"])


def test_replace_local_reconciles_only_explicit_central_file(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)
    deploy(source_root=source, home=home)

    relative = "skills/demo/SKILL.md"
    destination = home / ".agents/skills/demo/SKILL.md"
    destination.write_text("local runner edit\n", encoding="utf-8")
    unrelated = home / ".agents/skills/unrelated/SKILL.md"
    unrelated.parent.mkdir(parents=True)
    unrelated.write_text("user-owned skill\n", encoding="utf-8")
    (source / "skills/demo/SKILL.md").write_text("canonical package\n", encoding="utf-8")

    code, preview = deploy(
        source_root=source,
        home=home,
        dry_run=True,
        replace_local_files=[relative],
    )

    assert code == 0
    assert preview["status"] == "dry-run"
    assert any(item["kind"] == "replace" and item["path"] == relative for item in preview["actions"])
    assert destination.read_text(encoding="utf-8") == "local runner edit\n"

    code, report = deploy(source_root=source, home=home, replace_local_files=[relative])

    assert code == 0
    assert report["status"] == "applied"
    assert destination.read_text(encoding="utf-8") == "canonical package\n"
    assert unrelated.read_text(encoding="utf-8") == "user-owned skill\n"
    check_code, check_report = deploy(source_root=source, home=home, check=True)
    assert check_code == 0
    assert check_report["status"] == "healthy"

def test_replace_local_rejects_unknown_paths(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)

    with pytest.raises(DeploymentError, match="not a central source"):
        deploy(
            source_root=source,
            home=home,
            replace_local_files=["skills/not-in-package/SKILL.md"],
        )

def test_packaged_assets_support_central_deployment(tmp_path):
    home = tmp_path / "home"

    code, report = deploy(home=home)

    assert code == 0
    assert deployment.PACKAGE_ASSETS.is_dir()
    assert (deployment.PACKAGE_ASSETS / "skills").is_dir()
    assert not (deployment.PACKAGE_ASSETS / "project-kit").exists()
    assert report["source_revision"].startswith("package-")


def test_shipped_skill_shared_references_resolve_to_installed_docs(tmp_path):
    source = Path(__file__).parents[1] / ".agents/skills/backend-verification/SKILL.md"
    central = tmp_path / ".agents"

    rewritten = deployment._rewrite_skill_references(source.read_bytes(), central).decode("utf-8")

    assert "[`docs/runtime-adapters.md`](" in rewritten
    assert (central / "docs/runtime-adapters.md").as_posix() in rewritten


def test_codex_rule_replacement_and_provider_instructions_are_whole_file(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)
    deploy(source_root=source, home=home)
    deploy(source_root=source, home=home, adapter="antigravity")

    codex_instructions = home / ".codex/AGENTS.md"
    antigravity_instructions = home / ".gemini/AGENTS.md"
    codex_rules = home / ".codex/rules/default.rules"
    codex_instructions.write_text("Codex local content\n", encoding="utf-8")
    antigravity_instructions.write_text("Antigravity local content\n", encoding="utf-8")
    codex_rules.write_text("Codex local rule\n", encoding="utf-8")
    (source / "global/AGENTS.md").write_text("# Canonical global instructions\n", encoding="utf-8")
    (source / "rules/codex/default.rules").write_text(
        'prefix_rule(pattern=["git", "diff"], decision="allow")\n', encoding="utf-8"
    )

    replacements = ["instructions/codex/AGENTS.md", "rules/codex/default.rules"]
    code, preview = deploy(
        source_root=source,
        home=home,
        dry_run=True,
        replace_local_files=replacements,
    )
    assert code == 0
    assert preview["status"] == "dry-run"
    assert codex_instructions.read_text(encoding="utf-8") == "Codex local content\n"
    assert codex_rules.read_text(encoding="utf-8") == "Codex local rule\n"

    code, _ = deploy(source_root=source, home=home, replace_local_files=replacements)
    assert code == 0
    assert codex_instructions.read_text(encoding="utf-8") == "# Canonical global instructions\n"
    assert codex_rules.read_text(encoding="utf-8") == (
        'prefix_rule(pattern=["git", "diff"], decision="allow")\n'
    )

    code, preview = deploy(
        source_root=source,
        home=home,
        adapter="antigravity",
        dry_run=True,
        replace_local_files=["instructions/antigravity/AGENTS.md"],
    )
    assert code == 0
    assert preview["status"] == "dry-run"
    code, _ = deploy(
        source_root=source,
        home=home,
        adapter="antigravity",
        replace_local_files=["instructions/antigravity/AGENTS.md"],
    )
    assert code == 0
    assert antigravity_instructions.read_text(encoding="utf-8") == "# Canonical global instructions\n"


def test_antigravity_global_files_and_markdown_rules_are_whole_file_projections(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)

    code, report = deploy(source_root=source, home=home, adapter="antigravity")

    assert code == 0
    assert report["manifest_digest"] == json.loads(
        (home / ".agents/managed.json").read_text(encoding="utf-8")
    )["manifest_digest"]
    instruction_paths = [
        "instructions/antigravity/AGENTS.md",
        "instructions/antigravity/GEMINI.md",
        "instructions/antigravity/config/AGENTS.md",
        "instructions/antigravity/config/GEMINI.md",
    ]
    instruction_targets = [
        home / ".gemini/AGENTS.md",
        home / ".gemini/GEMINI.md",
        home / ".gemini/config/AGENTS.md",
        home / ".gemini/config/GEMINI.md",
    ]
    canonical_instructions = "# Global instructions\n"
    for target in instruction_targets:
        assert target.read_text(encoding="utf-8") == canonical_instructions

    rule_target = home / ".gemini/config/rules/example.md"
    assert rule_target.read_text(encoding="utf-8") == "shared rule\n"
    assert "rules/antigravity/example.md" in report["managed_files"]

    (source / "docs/rules/example.md").unlink()
    code, rule_prune = deploy(source_root=source, home=home, adapter="antigravity", prune=True)
    assert code == 0
    assert not rule_target.exists()
    assert any(
        item["kind"] == "remove" and item["path"] == "rules/antigravity/example.md"
        for item in rule_prune["actions"]
    )
    (source / "docs/rules/example.md").write_text("shared rule\n", encoding="utf-8")
    code, report = deploy(source_root=source, home=home, adapter="antigravity")
    assert code == 0
    assert rule_target.read_text(encoding="utf-8") == "shared rule\n"

    code, codex_prune = deploy(source_root=source, home=home, adapter="codex", prune=True)
    assert code == 0
    assert not any(
        item["kind"] == "remove" and item["path"].startswith(("rules/antigravity/", "instructions/antigravity/"))
        for item in codex_prune["actions"]
    )
    assert rule_target.read_text(encoding="utf-8") == "shared rule\n"

    for target in instruction_targets:
        target.write_text("local provider content\n", encoding="utf-8")
    rule_target.write_text("local rule content\n", encoding="utf-8")
    (source / "global/AGENTS.md").write_text("# Replaced global instructions\n", encoding="utf-8")
    (source / "docs/rules/example.md").write_text("replacement rule\n", encoding="utf-8")
    replacements = instruction_paths + ["rules/antigravity/example.md"]

    code, preview = deploy(
        source_root=source,
        home=home,
        adapter="antigravity",
        dry_run=True,
        replace_local_files=replacements,
    )
    assert code == 0
    assert preview["status"] == "dry-run"
    assert all(target.read_text(encoding="utf-8") == "local provider content\n" for target in instruction_targets)
    assert rule_target.read_text(encoding="utf-8") == "local rule content\n"

    code, _ = deploy(
        source_root=source,
        home=home,
        adapter="antigravity",
        replace_local_files=replacements,
    )
    assert code == 0
    assert all(
        target.read_text(encoding="utf-8") == "# Replaced global instructions\n"
        for target in instruction_targets
    )
    assert rule_target.read_text(encoding="utf-8") == "replacement rule\n"


def test_owned_files_update_and_unowned_conflicts_are_preserved(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)

    skill = source / "skills/demo/SKILL.md"
    skill.write_text(skill.read_text(encoding="utf-8") + "updated\n", encoding="utf-8")
    code, report = run_apply(source, project, home)
    assert code == 0
    assert "updated" in (home / ".agents/skills/demo/SKILL.md").read_text()
    assert any(item["kind"] == "update" for item in report["actions"])

    conflict = home / ".agents/skills/demo/SKILL.md"
    conflict.write_text("local change\n", encoding="utf-8")
    skill.write_text(skill.read_text(encoding="utf-8") + "again\n", encoding="utf-8")
    code, report = run_apply(source, project, home)
    assert code == 1
    assert conflict.read_text(encoding="utf-8") == "local change\n"
    assert any(item["kind"] == "preserve" for item in report["actions"])


def test_byte_identical_unmarked_file_is_adopted(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    destination = home / ".agents/skills/demo/SKILL.md"
    destination.parent.mkdir(parents=True)
    destination.write_bytes(
        deployment._rewrite_skill_references(
            (source / "skills/demo/SKILL.md").read_bytes(),
            home / ".agents",
        )
    )

    code, report = run_apply(source, project, home)

    assert code == 0
    assert any(item["kind"] == "adopt" for item in report["actions"])
    lock = json.loads((home / ".agents/managed.json").read_text())
    assert "skills/demo/SKILL.md" in lock["managed_files"]


def test_prune_only_removes_owned_unchanged_files(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)
    removed = home / ".agents/skills/demo/scripts/helper.txt"
    removed_codex_rule = home / ".codex/rules/default.rules"
    modified = home / ".agents/docs/templates/example.md"
    modified.write_text("local template\n", encoding="utf-8")
    (source / "skills/demo/scripts/helper.txt").unlink()
    (source / "docs/templates/example.md").unlink()
    (source / "rules/codex/default.rules").unlink()

    code, report = run_apply(source, project, home)

    assert code == 1
    assert report["status"] == "stale"
    assert "skills/demo/scripts/helper.txt" in report["obsolete_managed"]
    assert "docs/templates/example.md" in report["obsolete_managed"]
    assert "rules/codex/default.rules" in report["obsolete_managed"]
    assert removed.exists()
    assert removed_codex_rule.exists()
    assert modified.exists()
    assert not any(item["kind"] == "remove" for item in report["actions"])
    lock = json.loads((home / ".agents/managed.json").read_text(encoding="utf-8"))
    assert "skills/demo/scripts/helper.txt" in lock["managed_files"]

    check_code, check_report = run_apply(source, project, home, check=True)

    assert check_code == 1
    assert check_report["status"] == "drift"
    assert "skills/demo/scripts/helper.txt" in check_report["obsolete_managed"]
    assert "rules/codex/default.rules" in check_report["obsolete_managed"]

    code, report = run_apply(source, project, home, prune=True)

    assert code == 1
    assert not removed.exists()
    assert not removed_codex_rule.exists()
    assert modified.exists()
    assert any(item["kind"] == "remove" for item in report["actions"])
    assert report["status"] == "partial"
    assert any(item["kind"] == "preserve" and item["path"] == "docs/templates/example.md" for item in report["actions"])


def test_failed_application_rolls_back_and_writes_lock_last(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    calls = []
    original = deployment._atomic_write

    def fail_lock(path, data):
        calls.append(path.name)
        if path.name == "managed.json":
            raise OSError("simulated lock failure")
        return original(path, data)

    monkeypatch.setattr(deployment, "_atomic_write", fail_lock)
    with pytest.raises(DeploymentError, match="rolled back"):
        run_apply(source, project, home)

    assert calls[-1] == "managed.json"
    assert not (home / ".agents/skills/demo/SKILL.md").exists()
    assert not (project / "repo_config/general-os.lock.json").exists()


def test_apply_rejects_source_drift_before_writing(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    plan = deployment.build_plan(source_root=source, home=home)
    (source / "skills/demo/SKILL.md").write_text("changed\n", encoding="utf-8")

    with pytest.raises(DeploymentError, match="stale deployment plan: source changed"):
        deployment.apply_plan(plan)

    assert not (home / ".agents/skills/demo/SKILL.md").exists()
    assert not (project / "AGENTS.md").exists()


def test_apply_rejects_target_drift_before_writing(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    plan = deployment.build_plan(source_root=source, home=home)
    target = home / ".agents/skills/demo/SKILL.md"
    target.parent.mkdir(parents=True)
    target.write_text("newer local content\n", encoding="utf-8")

    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        deployment.apply_plan(plan)

    assert target.read_text(encoding="utf-8") == "newer local content\n"


def test_apply_rechecks_each_target_before_writing(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    user_target = home / ".agents/skills/demo/SKILL.md"
    original_restore = deployment._restore
    injected = False

    def mutate_next_target(path, data):
        nonlocal injected
        original_restore(path, data)
        if not injected and path != user_target:
            injected = True
            user_target.write_text("user edit\n", encoding="utf-8")

    monkeypatch.setattr(deployment, "_restore", mutate_next_target)
    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        run_apply(source, project, home)

    assert user_target.read_text(encoding="utf-8") == "user edit\n"


def test_plan_captures_target_precondition_with_action_decision(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)
    skill = source / "skills/demo/SKILL.md"
    skill.write_text("upstream update\n", encoding="utf-8")
    destination = home / ".agents/skills/demo/SKILL.md"
    original_action = deployment._action_for_current

    def mutate_after_decision(relative, path, desired, prior):
        action, current = original_action(relative, path, desired, prior)
        if relative == "skills/demo/SKILL.md" and action.kind == "update":
            path.write_text("user edit\n", encoding="utf-8")
        return action, current

    monkeypatch.setattr(deployment, "_action_for_current", mutate_after_decision)
    plan = deployment.build_plan(source_root=source, home=home)

    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        deployment.apply_plan(plan)

    assert destination.read_text(encoding="utf-8") == "user edit\n"


def test_plan_rejects_central_lock_changed_after_loader_read(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)
    (source / "docs/runtime-adapters.md").write_text("new adapter boundary\n", encoding="utf-8")
    lock_path = home / ".agents/managed.json"
    original_loader = deployment._load_central_lock

    def load_then_mutate(path):
        result = original_loader(path)
        newer = json.loads(path.read_text(encoding="utf-8"))
        newer["source_revision"] = "newer-metadata"
        path.write_bytes(deployment._json_bytes(newer))
        return result

    monkeypatch.setattr(deployment, "_load_central_lock", load_then_mutate)
    plan = deployment.build_plan(source_root=source, home=home)

    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        deployment.apply_plan(plan)

    assert json.loads(lock_path.read_text(encoding="utf-8"))["source_revision"] == "newer-metadata"


def test_rollback_preserves_user_edit_after_a_write(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    calls = 0
    original = deployment._atomic_write
    edited = home / ".agents/skills/demo/SKILL.md"

    def fail_after_user_edit(path, data):
        nonlocal calls
        calls += 1
        result = original(path, data)
        if path == edited:
            edited.write_text("user edit\n", encoding="utf-8")
        if path.name == "managed.json":
            raise OSError("simulated lock failure")
        return result

    monkeypatch.setattr(deployment, "_atomic_write", fail_after_user_edit)
    with pytest.raises(DeploymentError, match="rollback conflicts"):
        run_apply(source, project, home)

    assert edited.read_text(encoding="utf-8") == "user edit\n"


def test_invalid_central_lock_fails_closed(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    lock = home / ".agents/managed.json"
    lock.parent.mkdir(parents=True)
    lock.write_text('{"schema_version": 999}\n', encoding="utf-8")

    with pytest.raises(DeploymentError, match="unsupported central lock schema"):
        run_apply(source, project, home, dry_run=True)


def test_deployment_lock_has_bounded_wait(tmp_path, monkeypatch):
    if os.name == "nt":
        import msvcrt

        monkeypatch.setattr(
            msvcrt,
            "locking",
            lambda *_: (_ for _ in ()).throw(OSError(errno.EACCES, "busy")),
        )
    else:
        import fcntl

        monkeypatch.setattr(fcntl, "flock", lambda *_: (_ for _ in ()).throw(BlockingIOError("busy")))
    monkeypatch.setattr(deployment, "DEPLOYMENT_LOCK_TIMEOUT_SECONDS", 0.0)

    with pytest.raises(DeploymentError, match="deployment lock unavailable"):
        with deployment._deployment_lock(tmp_path):
            pass
