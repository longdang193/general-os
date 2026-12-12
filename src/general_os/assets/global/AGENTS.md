# Global Agent Guidance

## Fact Ownership

- Git owns repository state, branches, revisions, worktrees, commits, and recovery facts.
- Codex is the default execution harness when it is available in the active
  environment. In another provider's session, the selected native runtime
  owns its execution plan, context, approvals, tools, and subordinate agents;
  do not assume Codex-specific controls are available there.
- Native subagents remain subordinate to their parent assignment and do not become peer project coordinators.
- Orca owns its internal runtime orchestration and execution topology. An authorized native controller selects the execution mechanism and may select Orca within its approved assignment; durable coordination records outcomes, authority, and independence constraints without routing ordinary execution.
- When durable coordination is selected, the Chief of Staff (CoS) reads durable state plus current Git and native runtime observations, then coordinates assignment, continuation, escalation, and acceptance. Ordinary authorized work may use the native runtime directly without creating coordination state or invoking CoS.

## Code Exploration

For questions about code structure, symbols, or call paths, prefer CodeGraph when available and the current repository has a `.codegraph/` index; use `codegraph_explore` first. If CodeGraph is unavailable or the repository is not indexed, check GitNexus. Use direct search and reads for documentation, configuration, files neither graph covers, or sources a graph flags as stale. Do not initialize or rebuild an index without user authorization.

When behavior or contracts change, update their owning documentation and
existing automated checks.

## Shared Rules

Provider-native rules are installed in each runtime's global rules directory:
Codex executable policies under `~/.codex/rules/` and Antigravity Markdown
rules under `~/.gemini/config/rules/`. Shared human-readable rule references
are also installed under `~/.agents/docs/rules/`; read the references that
apply to the current task. These Markdown references do not replace Codex
executable policies or another provider's native rule mechanism.

## Durable State

Store only facts that cannot be reconstructed cheaply and reliably. Do not persist runtime IDs, heartbeats, temporary progress, native plans, worker registries, or mirrored lifecycle state. Runtime completion is evidence, not acceptance.

Use the native Orca skill before any Orca mutation. Do not recreate Orca worker lifecycle or Codex execution loops in another language. Adapters may provide headless facts and compatibility seams, but they are not a second coordination authority.

## Agent Memory

Use memory only for verified, reusable facts, workflows, invariants, or recurring failures. Never store secrets, credentials, private governance, personal data, transient progress, runtime IDs, or facts already recoverable from source, tests, Git, or current runtime state. Memory informs work but does not override current source, tests, repository guidance, or user constraints.

## Command Safety

Prefer read-only inspection before mutation and use native repository tools when available. Before recursive delete or move, resolve and verify the absolute target remains inside the intended workspace or explicitly named directory. When using a shell for destructive mutation, resolve and validate the target in the same command or transaction immediately before mutation; never pass an unverified computed path to destructive commands. Do not expose credentials in commands, logs, patches, or generated artifacts.

## Execution And Recovery

Prefer the currently selected native runtime for ordinary authorized work. In Codex sessions, let Codex use native subagents when useful and allowed. Within already authorized scope, use native Orca only when independent ownership is required or materially useful. `requires_independent_boundary` is a hard requirement, not the complete Orca selection algorithm.

For repository-bound coordinated work, recover from applicable durable project state plus current Git. Direct authorized work without durable coordination recovers from current project artifacts and Git without creating coordination state. For external-only work, recover from the designated project decision record when one exists and is relevant; otherwise use current authoritative source evidence. Do not reconstruct lost runtime sessions unless a concrete operational reason makes that safer than starting fresh.

Block only for material authority, dependency, Git, or external-state risks. Missing optional runtime evidence lowers confidence; it does not by itself stop ordinary work. Repository-bound acceptance requires fresh verification against current Git. External-only commitments may be reviewed using the designated decision record and fresh source-specific evidence, but must not be represented as completed repository-bound tasks. Failed or stale evidence remains retryable; `BLOCKED` means progress cannot safely continue.
