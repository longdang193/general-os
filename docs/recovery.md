# Recovery

Runtime loss is intentionally boring. For repository-bound coordinated work,
recover from durable intent plus current Git, not from Codex or Orca session
history. External-only work recovers from its designated project decision record
and authoritative source evidence. Direct authorized work without durable
coordination starts a fresh native assignment from the current Git state:

1. Read `state/coordination.json` when it exists and is part of the approved
   work boundary.
2. For repository-bound work, inspect the current branch, revision, worktree,
   conflicts, and changed files directly from Git. For an OpenSpec-enabled
   change, also inspect its active change artifacts and maintained
   specifications; use those artifacts for proposed and intended behavior,
   while Git remains authoritative for implementation reality. Resume from
   existing OpenSpec artifacts and compare pending checklist entries with
   current code, tests, and Git; reconcile discrepancies instead of blindly
   repeating unchecked work or recreating tasks already represented by the
   active change. For external-only work, inspect the designated decision
   record and authoritative source instead.
3. For coordinated work only, when a repository-bound completed task is needed
   for continuation, acceptance, or publication, run `python -m general_os state revalidate
   --state state/coordination.json [--task-id TASK_ID]` as an authorized,
   potentially state-changing reconciliation. It may demote completed tasks
   and save updated state; it is not read-only validation. It applies existing task-contract and dependency revalidation
   semantics; it does not perform Git verification and is not a required
   recovery ceremony for unrelated unfinished work. External-only decisions
   return to the designated project workflow instead of this task transition.
4. Determine unfinished dependency-ready semantic work, or redispatch the global
   goal when the task graph is empty. Goal-only state is intent-only and has no
   durable completion record; use it only for a material high-level commitment
   that cannot be safely or economically reconstructed from project-native
   records. Use a task graph when repository-bound General OS completion must
   be retained. External-only completion returns to the designated project
   decision record and workflow. If no durable coordination state exists, do
   not create it merely for recovery; continue with the native runtime.
5. For repository-bound tasks, treat legacy completed tasks without current
   acceptance identities as pending until fresh verification establishes
   completion again. For current completed tasks, revalidate the accepted
   task-contract fingerprint and dependency closure only when that result is
   being relied upon. The accepted `GitSnapshot.identity` remains historical
   evidence of where acceptance occurred; later commits or unrelated Git changes
   do not automatically demote completed tasks. A fresh current Git snapshot is
   still required before relying on the result for new acceptance or publication.
   When accepted and current identities differ, treat the affected completed
   tasks as ephemeral re-verification candidates. This is a signal for a
   decision that relies on their evidence, not a mandate for a global sweep;
   run task-level verification against current Git only before relying on the
   affected result, and do not persist a candidate list.
6. Reuse repository-bound evidence only after checking that it is fresh and
   applies to the current task and complete current Git snapshot identity.
7. Start a fresh native assignment. Use the current Codex runtime by default;
   use Orca only when the unfinished work needs an independent workstream and
   the configured boundary is available.

When requirements or design must materially change during recovery, use the
project's available native change-update workflow or project-owned edit
procedure. Pause only work that depends on unresolved decisions. Keep
same-intent refinements in the active change and use a separate change when it
improves scope clarity, ownership, or independent acceptance.

If repository-bound work has a material Git conflict, a required dependency is
unfinished, authority is insufficient, or a required independent boundary is
unavailable, block and preserve the workspace. For external-only work, block
only on its equivalent authority, dependency, or source-availability risk.
Missing optional runtime metadata lowers confidence but does not create a new
recovery ledger or automatically stop safe work.

There is no separate recovery runtime or recovery ledger. Do not reconstruct
lost runtime sessions, persist runtime IDs, or copy runtime progress into
`state/coordination.json`.

Central deployment recovery is similarly Git- and lock-bound. Read
`~/.agents/managed.json` and rerun `general-os deploy --adapter <provider>
--check`; do not reconstruct a runtime session or infer ownership from
timestamps. A failed deployment restores the files changed by that attempt
and writes provenance last. Locally modified or conflicting files remain
preserved for manual resolution. Provider global instructions are complete-file
projections; deployment never appends or merges them. Project Kit
adoption is deprecated; consumer repositories are not deployment targets.
