# general-os Repository Guidance

This repository implements durable coordination above Git and native agent
runtimes. Its project-specific responsibilities are durable intent, task
boundaries, dependencies, exceptional authority, and acceptance criteria when
coordination is selected. Native runtimes own ordinary execution and internal
orchestration.

## Repository Sources Of Truth

- Git owns repository state and recovery facts. The active plan owns workflow
  state; runtime sessions are not the recovery source.
- Source code, tests, contracts, and current Git state establish behavior.
- `.agents/skills/` owns reusable skill content. `docs/global/AGENTS.md` owns
  the provider-neutral global instructions installed for supported runtimes.
- `scripts/sync_agent_adapters.py` generates the package assets from those
  canonical sources. Do not edit generated files under
  `src/general_os/assets/` directly.
- `src/general_os/assets/project-kit/` is deprecated. Do not add to it or use
  it as an installation source.

## Project Boundaries

- `state/coordination.json` contains durable project coordination facts only.
  Do not persist runtime IDs, heartbeats, temporary progress, native plans,
  worker registries, or mirrored lifecycle state.
- Orca owns its internal worker lifecycle and execution topology. Read the
  applicable native Orca skill before an Orca mutation. Python adapters may
  expose headless facts and compatibility seams, but must not become a second
  coordination authority.
- Profiles are authored in `agents/*.toml` and resolved directly by the
  runtime adapters; do not introduce a second profile registry.
- Keep project-specific intent, architecture, code, tests, and decisions in
  this repository. Do not duplicate provider-neutral global policy here.

## Changes And Verification

- Read scoped `AGENTS.md` files before changing files beneath their
  directories.
- Keep changes aligned with their owning code, documentation, and
  configuration layers. Update documentation when behavior or contracts
  change.
- For material backend changes, use the backend-verification skill. For
  material frontend or accessibility changes, follow the frontend UI rule and
  the selected design skill.
- For canonical skill, global-instruction, or adapter changes, update the
  canonical source and run `uv run python scripts/sync_agent_adapters.py`.
  Verify with `uv run python scripts/sync_agent_adapters.py --check`.
- Never expose credentials, private governance, personal data, or local state
  in public outputs.
