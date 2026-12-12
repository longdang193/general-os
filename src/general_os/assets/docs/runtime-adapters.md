# Runtime Adapters

Runtime boundaries are thin observations and handoffs to native runtimes, not
alternate owners of coordination policy.

The current Codex runtime is the primary execution path. It owns Goal Mode,
`update_plan`, context, approvals, tools, native subagents, and execution
lifecycle. General-os supplies durable intent, acceptance boundaries, and
exceptional authority only when coordination is selected; ordinary authorized
work may use Codex directly. It does not reimplement a Codex transport or
runtime registry.

The Orca capability is optional. Within already authorized scope, the native
working controller may select Orca when independent orchestration materially
helps; `orca_enabled` is permission/configuration, not runtime health and not
an authority escalation. The active native controller chooses the smallest
effective execution boundary using task requirements, available capabilities,
expected benefit, cost, and coordination overhead. Prefer Codex for ordinary
work, but select Orca whenever its native orchestration offers material
benefit. `requires_independent_boundary: true` makes Orca availability a hard
boundary; `false` does not prohibit Orca selection. Required independent work
blocks when Orca is disabled or unavailable rather than falling back to Codex.

`general-os` observes current Orca availability through the CLI `status --json`
boundary. The repository `orca-orchestration` skill loads the installed,
version-matched guidance for the selected native Orca path before mutation;
simple independent assignments use lightweight handoff guidance, while
supervised assignments use the native orchestration guidance. worker lifecycle,
inspection, retry, release, and cleanup remain inside native Orca.

After an authorized native controller selects Orca, native guidance chooses the
smallest useful execution path. That topology choice is not a durable general-os
routing field.

`agents/*.toml` is the sole profile registry. Profile names do not imply
runtime model or effort values. Explicit facts may be projected one way to the
selected native runtime; missing facts inherit native defaults. Orca remains
harness-neutral and may run Codex, Claude, or another explicitly supported
harness according to the resolved runtime configuration.
Shipped profiles may carry verified Codex model and effort preferences. These
are explicit optional runtime settings where supported, not universal routing
truth; missing or unsupported settings fall back to native behavior.
Project-local profiles may provide other explicit facts when a runtime
constraint is intentional. The runtime adapter passes explicit values through
without maintaining another combo or model registry.
Use `general-os profile resolve --name <name> --directory agents` to inspect
the deterministic projection without launching a runtime. The command never
infers model or effort from rank or profile name.

When coordinated work selects Orca, general-os hands the native Orca entrypoint
selected by the installed version a semantic workstream contract:
objective, task identity, relevant context and constraints, acceptance/evidence
requirements, explicit profile facts, and the relevant repository or work
boundary. The selected native path owns internal orchestration and execution
topology, including decomposition, workers, supervision, retries, nested
helpers, fan-in, and cleanup when those capabilities are used. A supervised
path may return an outcome/evidence bundle reporting success, partial progress,
failure, or a material blocker. A lightweight ownership handoff may return
only a transfer acknowledgement, if the native path reports one; transfer is
not semantic task completion.

`build_orca_launch(project_profile(profile), assignment)` remains a low-level
one-way leaf/compatibility projection into the native CLI. Orca requires an explicit
`harness`; `model`, `effort`, and `instructions` may be omitted and
then retain their native defaults subject to launch validation. Explicit values
map to `--agent`, `--model`, `--effort`, and `--prompt`. The helper is not the
conceptual multi-agent boundary and the handoff remains an ephemeral command
description, not a second profile registry or a durable runtime record. A
semantic profile without an explicit harness is not by itself a complete Orca
launch configuration.

The maintained Python Orca surface only observes `orca status --json` for
read-only smoke evidence. It does not dispatch, inspect, cancel, or mirror
workers. Transient Orca failure does not mutate policy.

Orca status observation uses a 30-second default timeout unless the caller
supplies another timeout. Malformed or unsupported status envelopes return a
bounded failed observation with an actionable message.

Acceptance does not infer independent execution from Orca reachability or
runtime completion. The owning verifier or controller must inspect current Git
and provide ephemeral typed boundary evidence bound to the current Git snapshot
identity when the acceptance contract requires it; no worker or runtime
identifier is persisted.

Neither adapter writes runtime IDs, heartbeats, progress, or lifecycle mirrors
into `state/coordination.json`.

## Deployment adapter

Deployment adapters install shared skills and references, then replace the
complete provider global instruction files with the canonical global
instructions. Codex receives `~/.codex/AGENTS.md`. Antigravity receives
`~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`,
`~/.gemini/config/AGENTS.md`, and `~/.gemini/config/GEMINI.md`. Antigravity's
Markdown rules from `docs/rules/*.md` are also installed under
`~/.gemini/config/rules/`. These are whole-file projections; deployment never
appends or merges provider instructions or rule files. Codex also receives
repository-owned execution policy files from `providers/codex/rules/*.rules`
under `~/.codex/rules/`; these differ from the Markdown guidance in
`docs/rules/`. The adapters do not project credentials, create runtime
registries, or implement execution loops.
