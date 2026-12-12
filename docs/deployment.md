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
owners. In a Git checkout, the sync rejects untracked files inside those
canonical source trees so local files cannot enter package assets accidentally.
New canonical files must be added to Git before packaging. A source archive
without `.git` uses only the files included in that archive. A check reports
drift without writing.

## User Installation

`general-os deploy` installs skills, shared reference docs, and global
instructions in one managed operation. Skills are installed under
`~/.agents/skills/`; reference docs are installed under `~/.agents/docs/`.
Provider instructions replace the provider's complete global `AGENTS.md` file:

- Codex: `~/.codex/AGENTS.md`
- Antigravity: `~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`,
  `~/.gemini/config/AGENTS.md`, and `~/.gemini/config/GEMINI.md`

If a target differs from the managed source, choose a resolution for that
target: replace the complete file, preserve that file and continue with other
eligible targets, or abort the sync. Existing authorization to replace means
complete replacement; it never means appending or merging. The maintained sync
workflow must present these choices when no applicable choice has already been
authorized.

Antigravity global Markdown rules from `docs/rules/*.md` are installed under
`~/.gemini/config/rules/`, with each source filename preserved. They are
complete-file projections of their canonical rule documents.

Codex execution policies are a separate provider surface. Canonical
`providers/codex/rules/*.rules` files are installed as complete files under
`~/.codex/rules/`. The human-readable Markdown references in `docs/rules/` are
installed under `~/.agents/docs/rules/` and are not Codex execution policies.
When no canonical `.rules` source exists, deployment leaves user-local Codex
policy files unmanaged and unchanged.

The ownership lock is `~/.agents/managed.json`. It records the source identity
and hashes of installed files. A source checkout with Git metadata records its
`HEAD`; without that metadata, it records `working-tree`. A packaged
installation records `package-<version>`, which identifies the package version
rather than a Git commit. The deploy CLI preserves an unowned or
locally modified target and reports a conflict unless its exact path is
authorized with `--replace-local PATH`. The sync workflow asks when no
applicable prior choice authorizes replacing or preserving that target. A
preserve choice leaves that target unchanged while other eligible targets may
still be deployed. Never append or merge provider instructions or rule files.

```text
general-os deploy --adapter codex --dry-run
general-os deploy --adapter codex --check
general-os deploy --adapter codex
general-os deploy --adapter antigravity --dry-run
general-os deploy --adapter antigravity
general-os deploy --adapter codex --prune
general-os deploy --adapter codex --replace-local instructions/codex/AGENTS.md
```

`--dry-run` previews without writing. `--check` reports drift without writing.
A normal deployment preserves locally modified or unowned content and returns
`partial` with a nonzero exit code when a managed surface conflicts. It also
reports obsolete managed files as `stale` with a nonzero exit code until an
explicit `--prune` removes unchanged files. Resolve each reported conflict or
explicitly use `--replace-local PATH` after preview.
For a canonical Codex rule, use its managed path such as
`rules/codex/<name>.rules` only when that source file exists.
`--prune` removes only unchanged files still owned by the lock. A normal deploy
retains obsolete managed files and their ownership records, and reports them as
stale so a later explicit `--prune` can remove them safely. Provider ownership
is cumulative: deploying or pruning one adapter does not disown or remove
another adapter's instruction file. Deployment never deletes the deprecated
`~/.agents/general-os/` tree or other unowned files.

Project Kit adoption is deprecated and unsupported. Repository-specific
instructions remain in each repository's own `AGENTS.md`; deployment does not
seed or synchronize consumer repositories.
