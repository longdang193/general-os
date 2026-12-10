---
name: syncing-project-kit-and-adapters
description: Use when reconciling general-os canonical guidance, packaged Project Kit assets, profile or runtime-policy projections, or generated platform adapter views.
---

# Syncing Project Kit And Adapters

## Purpose

Keep each maintained runtime surface aligned with its authoritative source without creating a second generator, policy owner, or deployment path. Git and repository contracts determine source ownership; a successful file copy alone does not prove a valid sync.

## When to Use

- A canonical skill, project-kit file, profile, runtime policy, or adapter view changed.
- A package or consumer surface appears stale or inconsistent with its source.
- A user asks to sync the kit, adapters, or installed runtime guidance.

Do not use this skill for ordinary `general-os deploy` adoption. Project adoption seeds absent files and is not an ongoing project-file sync.

## Procedure

1. **Establish scope.** Read repository `AGENTS.md` and scoped guidance. Inspect `git status --short`, branch, and current revision. Preserve pre-existing edits and untracked files. List exact source and destination surfaces in scope; do not broaden to unrelated consumers or user installations.
2. **Resolve ownership.** Trace each requested file to its canonical owner using repository docs, tests, manifests, and maintained scripts. Current repository mappings include:
   - `.agents/skills/<name>/` → `src/general_os/assets/skills/<name>/` for packaged skill assets.
   - `agents/*.toml` → `src/general_os/assets/project-kit/agents/` for packaged profile copies.
   - `repo_config/runtime-policy.toml` → `src/general_os/assets/project-kit/repo_config/runtime-policy.toml` for the packaged policy copy.
   - Repository `docs`/`runtime-adapters.md` → packaged `src/general_os/assets`/`docs`/`runtime-adapters.md` for the reference copy.
   - `src/general_os/assets/project-kit/AGENTS.md` is a kit source unless repository evidence identifies another canonical owner.
   - `src/general_os/assets/skills/` → `~/.agents/skills/` is the installed runtime skill surface.
   - Repository `docs`/`rules`, `docs`/`templates`, and the runtime-adapter reference → corresponding packaged assets and `~/.agents/general-os`/`docs` are centrally installed shared docs.
   - Generated platform views (including `.agents/rules/`, when present) require their own documented canonical source and maintained generator. Do not infer ownership from a matching filename.
3. **Find the maintained sync path.** Search repository instructions, scripts, build configuration, CI, and tests for a declared generator or sync command. Use it as documented, first in preview/check mode when available. Known canonical/package pairs in step 2 are maintained mirrors: when no generator exists, update the canonical source, copy only the scoped files to the package mirror, and verify byte identity. Whenever a shared skill under `.agents/skills/` or its packaged copy changes, always run `general-os deploy --adapter codex --check` and `general-os deploy --adapter codex --dry-run` to inspect the installed skill for drift, even when installation is not authorized. These checks are read-only; they do not regenerate kit assets or platform adapter views. For other central user installation changes in scope, run the same checks. A validator or hash comparison verifies state but is not a generator.
4. **Fail closed on missing ownership or tooling.** If the source or destination map cannot be established, stop before changing derived outputs. Generated platform views require their documented generator; if absent, report the exact unresolved surface and missing evidence. Do not invent a sync script, hand-edit generated views, copy from a consumer installation, or claim completion.
5. **Apply the smallest sync.** Change canonical sources first and refresh required package mirrors. Deploy centrally only when the request authorizes installation; `general-os deploy --adapter codex` targets the current user's central installation. It preserves locally modified or unowned files. Do not use `--repo`, `--prune`, or edit consumer repositories unless separately authorized. Do not commit or push unless separately authorized.
6. **Verify every boundary.** Run relevant sync/check commands and focused tests. Compare canonical and packaged copies byte-for-byte where contracts require identity. Check generated views against their canonical inputs, inspect output file inventory for missing or unexpected files, and run `git diff --check`. Confirm repeated sync is idempotent when the generator supports it.
7. **Report evidence.** Name each source, package mirror, installed path, command, test, and result. Separate regenerated, installed, verified-only, skipped, and blocked surfaces. State any user installation or consumer repository not updated. Never call a dry run or partial sync complete.

## Safety Rules

- Canonical sources own semantics; packaged assets and platform views are projections unless repository evidence says otherwise.
- Do not treat deployment as adapter generation, project adoption as project synchronization, or profile projection as a second profile registry. The central deployment check is read-only; applying deployment requires installation authorization.
- Keep runtime credentials, private governance, personal data, and local state out of kit assets and public adapter outputs.
- Do not resolve a mismatch by updating both sides blindly. Determine which side owns the fact first.
- A failed or unavailable sync tool is a blocker for its derived outputs, not permission to improvise a replacement.

## Verification Checklist

- [ ] Scope and source ownership established for every target.
- [ ] Maintained generator used, or scoped canonical/package mirrors synchronized and byte-compared.
- [ ] No unrelated or consumer-owned files overwritten.
- [ ] Required package copies and generated views match their canonical inputs.
- [ ] For every changed shared skill, central `--check` and `--dry-run` were reviewed; any drift is reported, and deployment remains a separate authorized action.
- [ ] For other central installation changes in scope, `--check` and `--dry-run` were reviewed, then authorized deployment was verified.
- [ ] Focused tests and sync checks pass; diff contains no whitespace errors.
- [ ] Report identifies remaining drift, skipped targets, and blockers.
