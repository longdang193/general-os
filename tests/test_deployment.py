import errno
import json
import os
from pathlib import Path

import pytest

from general_os import deployment
from general_os.deployment import DeploymentError, deploy


def make_source(root: Path) -> None:
    files = {
        ".agents/skills/demo/SKILL.md": "---\nname: demo\ndescription: Use when testing.\n---\nSee `docs/rules/example.md`, `docs/templates/example.md`, and `docs/runtime-adapters.md`.\n",
        ".agents/skills/demo/scripts/helper.txt": "complete skill directory\n",
        "docs/rules/example.md": "shared rule\n",
        "docs/templates/example.md": "shared template\n",
        "docs/runtime-adapters.md": "adapter boundary\n",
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
    return deploy(project, source_root=source, home=home, adopt=True, **kwargs)


def test_first_install_copies_complete_skills_and_seeds_only_absent_project_files(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)

    code, report = run_apply(source, project, home)

    assert code == 0
    assert report["status"] == "applied"
    central = home / ".agents" / "general-os"
    skills = home / ".agents" / "skills"
    installed = (skills / "demo/SKILL.md").read_text(encoding="utf-8")
    assert "See `docs/rules/example.md`" not in installed
    assert "See `docs/templates/example.md`" not in installed
    assert (skills / "demo/scripts/helper.txt").exists()
    assert str(central / "docs" / "rules" / "example.md").replace("\\", "/") in installed
    assert str(central / "docs" / "templates" / "example.md").replace("\\", "/") in installed
    assert (project / "AGENTS.md").read_text(encoding="utf-8") == "project guidance\n"
    assert (project / "agents/review.toml").exists()
    assert (project / "agents/ui.toml").exists()
    assert not (project / "state/coordination.json").exists()
    adoption = json.loads((project / "repo_config/general-os.lock.json").read_text())
    assert set(adoption) == {"schema_version", "adopted_from", "adopted_revision", "seeded_paths"}
    assert "runtime_ids" not in json.dumps(adoption)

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
    assert not (home / ".agents" / "general-os").exists()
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
    assert (home / ".agents/general-os/managed.json").exists()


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


def test_project_adoption_discovers_new_profile_files(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    future_profile = source / "agents/future.toml"
    future_profile.write_text('name = "future"\nprovider = "native"\n', encoding="utf-8")

    code, _ = run_apply(source, project, home)

    assert code == 0
    assert (project / "agents/future.toml").read_text(encoding="utf-8") == future_profile.read_text(encoding="utf-8")


def test_shared_skill_updates_and_conflicts_are_checked_at_runtime_discovery_path(tmp_path):
    source = tmp_path / "source"
    home = tmp_path / "home"
    source.mkdir()
    make_source(source)
    deploy(source_root=source, home=home)

    skill = source / ".agents/skills/demo/SKILL.md"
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
    (source / ".agents/skills/demo/SKILL.md").write_text("canonical package\n", encoding="utf-8")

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

def test_replace_local_rejects_project_adoption_and_unknown_paths(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)

    with pytest.raises(DeploymentError, match="central deployment only"):
        run_apply(
            source,
            project,
            home,
            replace_local_files=["skills/demo/SKILL.md"],
        )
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
    assert (deployment.PACKAGE_ASSETS / "project-kit/AGENTS.md").is_file()
    assert "Build the general-os coordination layer" not in (
        deployment.PACKAGE_ASSETS / "project-kit/AGENTS.md"
    ).read_text(encoding="utf-8")
    assert report["source_revision"].startswith("package-")


def test_project_adoption_is_inert_after_existing_lock(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)

    seeded = project / "AGENTS.md"
    seeded.write_text("project choice\n", encoding="utf-8")
    (project / "custom.md").write_text("project choice\n", encoding="utf-8")
    (source / "AGENTS.md").write_text("changed package guidance\n", encoding="utf-8")

    code, report = run_apply(source, project, home, check=True)

    assert code == 0
    assert report["status"] == "healthy"
    assert seeded.read_text(encoding="utf-8") == "project choice\n"
    assert (project / "custom.md").exists()

    seeded.unlink()
    code, report = run_apply(source, project, home, check=True)

    assert code == 0
    assert report["status"] == "healthy"
    assert not seeded.exists()


def test_adoption_revision_remains_stable_after_central_source_update(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)
    adoption_path = project / "repo_config/general-os.lock.json"
    first = json.loads(adoption_path.read_text(encoding="utf-8"))

    (source / ".agents/skills/demo/SKILL.md").write_text("updated\n", encoding="utf-8")
    run_apply(source, project, home)
    second = json.loads(adoption_path.read_text(encoding="utf-8"))

    assert second["adopted_revision"] == first["adopted_revision"]


def test_owned_files_update_and_unowned_conflicts_are_preserved(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    run_apply(source, project, home)

    skill = source / ".agents/skills/demo/SKILL.md"
    skill.write_text(skill.read_text(encoding="utf-8") + "updated\n", encoding="utf-8")
    code, report = run_apply(source, project, home)
    assert code == 0
    assert "updated" in (home / ".agents/skills/demo/SKILL.md").read_text()
    assert any(item["kind"] == "update" for item in report["actions"])

    conflict = home / ".agents/skills/demo/SKILL.md"
    conflict.write_text("local change\n", encoding="utf-8")
    skill.write_text(skill.read_text(encoding="utf-8") + "again\n", encoding="utf-8")
    code, report = run_apply(source, project, home)
    assert code == 0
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
            (source / ".agents/skills/demo/SKILL.md").read_bytes(),
            home / ".agents" / "general-os",
        )
    )

    code, report = run_apply(source, project, home)

    assert code == 0
    assert any(item["kind"] == "adopt" for item in report["actions"])
    lock = json.loads((home / ".agents/general-os/managed.json").read_text())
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
    modified = home / ".agents/general-os/docs/templates/example.md"
    modified.write_text("local template\n", encoding="utf-8")
    (source / ".agents/skills/demo/scripts/helper.txt").unlink()
    (source / "docs/templates/example.md").unlink()

    code, report = run_apply(source, project, home, prune=True)

    assert code == 0
    assert not removed.exists()
    assert modified.exists()
    assert any(item["kind"] == "remove" for item in report["actions"])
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
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)
    (source / ".agents/skills/demo/SKILL.md").write_text("changed\n", encoding="utf-8")

    with pytest.raises(DeploymentError, match="stale deployment plan: source changed"):
        deployment.apply_plan(plan)

    assert not (home / ".agents/skills/demo/SKILL.md").exists()
    assert not (project / "AGENTS.md").exists()


def test_apply_rejects_project_source_drift_before_writing(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)
    (source / "AGENTS.md").write_text("changed project guidance\n", encoding="utf-8")

    with pytest.raises(DeploymentError, match="stale deployment plan: source changed"):
        deployment.apply_plan(plan)

    assert not (project / "AGENTS.md").exists()


def test_apply_rejects_target_drift_before_writing(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)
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
    user_target = project / "AGENTS.md"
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
    skill = source / ".agents/skills/demo/SKILL.md"
    skill.write_text("upstream update\n", encoding="utf-8")
    destination = home / ".agents/skills/demo/SKILL.md"
    original_action = deployment._action_for_current

    def mutate_after_decision(relative, path, desired, prior):
        action, current = original_action(relative, path, desired, prior)
        if relative == "skills/demo/SKILL.md" and action.kind == "update":
            path.write_text("user edit\n", encoding="utf-8")
        return action, current

    monkeypatch.setattr(deployment, "_action_for_current", mutate_after_decision)
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)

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
    lock_path = home / ".agents/general-os/managed.json"
    original_loader = deployment._load_central_lock

    def load_then_mutate(path):
        result = original_loader(path)
        newer = json.loads(path.read_text(encoding="utf-8"))
        newer["source_revision"] = "newer-metadata"
        path.write_bytes(deployment._json_bytes(newer))
        return result

    monkeypatch.setattr(deployment, "_load_central_lock", load_then_mutate)
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)

    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        deployment.apply_plan(plan)

    assert json.loads(lock_path.read_text(encoding="utf-8"))["source_revision"] == "newer-metadata"


def test_plan_rejects_project_lock_created_after_loader_read(tmp_path, monkeypatch):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    deploy(source_root=source, home=home)
    lock_path = project / "repo_config/general-os.lock.json"
    original_loader = deployment._load_project_lock

    def load_then_create(path):
        result = original_loader(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(
            deployment._json_bytes(
                {
                    "schema_version": deployment.SCHEMA_VERSION,
                    "adopted_from": "general-os",
                    "adopted_revision": "newer-metadata",
                    "seeded_paths": ["AGENTS.md"],
                }
            )
        )
        return result

    monkeypatch.setattr(deployment, "_load_project_lock", load_then_create)
    plan = deployment.build_plan(project, source_root=source, home=home, adopt=True)

    with pytest.raises(DeploymentError, match="stale deployment plan: target changed"):
        deployment.apply_plan(plan)

    assert json.loads(lock_path.read_text(encoding="utf-8"))["adopted_revision"] == "newer-metadata"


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


def test_residue_is_report_only_unless_strict_migration(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    legacy = project / ".agents/rules"
    legacy.mkdir(parents=True)
    (project / ".agents/skills/skill-old").mkdir(parents=True)
    run_apply(source, project, home)

    code, report = run_apply(source, project, home, check=True)
    assert code == 0
    assert report["residue"]
    strict_code, _ = run_apply(source, project, home, check=True, strict_migration=True)
    assert strict_code == 1


def test_invalid_central_lock_fails_closed(tmp_path):
    source = tmp_path / "source"
    project = tmp_path / "project"
    home = tmp_path / "home"
    source.mkdir()
    project.mkdir()
    make_source(source)
    lock = home / ".agents/general-os/managed.json"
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
