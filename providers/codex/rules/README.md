# Codex Execution Policies

This directory is the canonical source for portable Codex execution policy
files. Add Codex `execpolicy` syntax in `*.rules` files here; the package sync
projects them to `src/general_os/assets/rules/codex/`, and deployment installs
them under `~/.codex/rules/`.

These executable policies are separate from the human-readable shared guidance
in `docs/rules/`. Do not copy user-local or project-specific command approvals
into this directory. Keep only reviewed, repository-owned policy that should be
distributed to every configured Codex installation.
