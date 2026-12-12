# Agent Guidance Sync And Deployment

`docs/global/AGENTS.md` is the sole canonical source for provider-neutral global
instructions. `.agents/skills/` is the sole canonical source for reusable
skills. `docs/rules/`, `docs/templates/`, and `docs/runtime-adapters.md` own
their respective shared references. Generated package assets under
`src/general_os/assets/` are projections and are never edited independently.

Run the sync before packaging or deployment:

```text
uv run python scripts/sync_agent_adapters.py
uv run python scripts/sync_agent_adapters.py --check
```

Package builds run the same sync automatically. The sync refreshes the packaged
global instructions, skill directories, and shared docs from their canonical
owners. A check reports drift without writing.

## User Installation

`general-os deploy` installs skills, shared reference docs, and global
instructions in one managed operation. Skills are installed under
`~/.agents/skills/`; reference docs are installed under `~/.agents/docs/`.
Provider instructions are installed as managed blocks in the provider's global
`AGENTS.md`, preserving content outside those blocks:

- Codex: `~/.codex/AGENTS.md`
- Antigravity: `~/.gemini/AGENTS.md`

The ownership lock is `~/.agents/managed.json`. It records the source revision
and hashes of files or managed instruction blocks. Locally changed managed
blocks and unowned files are preserved and reported as conflicts. Updates to a
managed instruction block preserve unrelated provider guidance in the same
file.

```text
general-os deploy --adapter codex --dry-run
general-os deploy --adapter codex --check
general-os deploy --adapter codex
general-os deploy --adapter antigravity --dry-run
general-os deploy --adapter antigravity
general-os deploy --adapter codex --prune
general-os deploy --adapter codex --replace-local skills/demo/SKILL.md
```

`--dry-run` previews without writing. `--check` reports drift without writing.
A normal deployment preserves locally modified or unowned content and returns
`partial` with a nonzero exit code when a managed surface conflicts. Resolve the
reported conflict or explicitly use `--replace-local PATH` after preview.
`--prune` removes only unchanged files or managed blocks still owned by the
lock. Provider ownership is cumulative: deploying or pruning one adapter does
not disown or remove another adapter's managed instruction block. Deployment
never deletes the deprecated `~/.agents/general-os/` tree or other unowned
files.

Project Kit adoption is deprecated and unsupported. Repository-specific
instructions remain in each repository's own `AGENTS.md`; deployment does not
seed or synchronize consumer repositories.
