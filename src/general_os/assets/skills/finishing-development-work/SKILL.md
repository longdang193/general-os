---
name: finishing-development-work
description: Use when verified development work needs an authorized commit, push, merge, pull request, retention, or cleanup disposition.
---
# Finishing A Development Branch

## Role

Finish verified development work through one explicitly selected Git disposition: commit, push branch and create or update pull request, local fast-forward merge, keep workspace unchanged, or discard with destructive confirmation.

This skill owns Git reconciliation and Git-managed branch/worktree cleanup after verification. It does not implement remaining work, decide product behavior, publish curated output, clean assignment-owned disposable artifacts, or weaken failed checks.

The canonical publication authority is [`docs/rules/publication-boundary.md`](docs/rules/publication-boundary.md).
This skill references that rule and does not redefine its ownership.

## Preconditions

Require a fresh accepted task-proof handoff plus a fresh `verified` result from
`verification-before-completion` for task-bound work before branch or PR
publication, final merge, or cleanup. For ordinary direct execution and Level 1
goal-only intent, require current Git facts and focused native/project
verification; invoke the General OS verifier only when the approved scope
explicitly requires that evidence handoff. The evidence must contain:

- workspace path and creation mechanism
- branch or detached state
- verified HEAD
- verified staged, unstaged, and untracked in-scope state
- base branch and base commit when known
- verification commands and results
- approved deferrals and residual risks

Direct and Level 1 evidence is not durable task acceptance and must not be
written into `state/coordination.json`.

If publication, integration, or final merge lacks applicable fresh successful
verification, stop that disposition. A user-authorized keep requires current
Git inspection and reporting, not implementation acceptance. An explicitly
authorized discard requires exact ownership, preservation checks, retirement
evidence, and destructive authorization; it does not require successful
implementation verification.

## Delegated Executor Boundary

When verified work used external worker runtime or another delegated executor:

- Treat executor output as claims. Require current Git evidence and the owning
  native/project verification before ordinary disposition; require the verified
  handoff from `verification-before-completion` only for durable General OS
  commitments.
- Never stage executor-local runtime state, credentials, provider bindings, or
  user-local handoff artifacts. Canonical in-scope
  repository configuration such as `agents/*.toml` remains eligible.
- `BLOCKED`, `FAIL`, missing proof, or workspace mismatch prevents completion
  disposition. Preserve current changes and return the required controller
  decision.
- This skill does not launch, resume, or clean executor runtime state. Run only
  repository-declared generated-surface checks required by the verified handoff.

## Authorization Rule

Verification makes closure actions eligible. Closure actions still require
explicit user authorization or an applicable repository policy; an
implementation plan does not grant Git or publication authority.

If the user or applicable repository policy has already selected an eligible
closure action, proceed with that action after fresh verification instead of
asking for the same closure choice again. Present options only when no closure
choice is already authorized. Destructive or otherwise separately restricted
actions still require their applicable explicit authority.

Routine reversible local Git work—inspection, local branch creation, verified
commits, and read-only fetch—may proceed within the approved scope and
repository workflow; it is not publication authority. Require explicit
action-specific authority for push, merge, release, force operations,
conflict resolution, destructive discard or cleanup, stash destruction,
worktree removal, and unrelated workstream mutation. Implementation plans may
describe an intended workstream or PR workflow, but they do not grant
publication or destructive authority. `finishing-development-work` owns
worktree cleanup after retirement, clean-state proof, released retention
dependencies, and exact authorization. Direct or exceptional base mutation,
force push, PR retargeting, branch-protection bypass, semantic conflict
resolution, destructive recovery, unknown-file discard, and merging another
workstream remain user-authorized. An implementation plan does not grant Git or
publication authority.

Never infer a file is “superseded.” Before reconciliation can remove or overwrite
content, show every overlapping file with hashes and diff summary, then require an
explicit per-file disposition: **restore**, **reconcile**, **keep current**, or
**delete**. Unknown files default to **preserve**. Never drop a stash or run `git clean`
before disposition approval.

## 1. Reconfirm Repository State

Inspect without mutation:

```powershell
git rev-parse --show-toplevel
git rev-parse --git-dir
git rev-parse --git-common-dir
git branch --show-current
git rev-parse HEAD
git status --short --branch
git remote -v
git worktree list --porcelain
git stash list
```

Compare current state with verified handoff.

Invalidate affected verification when any of these changed content or integration result:

- file edit after verification
- generated refresh after verification
- commit hook modifying files
- rebase
- conflict resolution
- merge
- base branch update affecting integration
- stash apply or pop affecting workstream files

Rerun required checks before proceeding after invalidation.

## 2. Classify Workspace

Identify:

- primary checkout or linked worktree
- native-managed or manually created worktree
- named workstream branch or detached HEAD
- base branch and worktree where base is checked out
- clean, staged, unstaged, and untracked state
- workstream-related versus unrelated stashes
- remote and upstream configuration

Do not assume `main`, `origin`, named workstream branch, clean tree, or same-worktree base checkout.

## 3. Resolve Detached HEAD

If work is at detached HEAD:

1. identify verified commits and working-tree changes
2. propose branch name and base
3. follow the approved local branch workflow
4. create a branch before commit, push, pull request, or merge

Do not leave verified commits reachable only by detached HEAD.

## 4. Reconcile Uncommitted Work

If verified in-scope changes are uncommitted:

1. show exact staged, unstaged, and untracked scope
2. preserve unrelated changes
3. use the approved commit message or choose a concise message from the verified scope
4. stage only approved files
5. commit
6. inspect hook output and repository state
7. treat a content-preserving local commit as a Git identity transition, not
   behavioral proof failure; rebind closure evidence to the new committed HEAD
   without creating, rewriting, or upgrading verifier-produced `PASS`
   evidence. Acceptance still requires evidence valid for the new Git state;
   reuse prior behavioral checks only when their validity is established.
8. rerun affected verification if hooks changed content or integration result

Do not use broad staging when unrelated changes exist.

## 5. Present Closure Options

When no closure choice is already authorized, present only eligible options:

1. **Push branch and create or update pull request**
2. **Merge locally with fast-forward only**
3. **Keep branch and worktree unchanged**
4. **Discard branch or worktree** with explicit destructive confirmation
5. **Direct push to base branch** only when user explicitly requests it and repository policy permits

State exact branch, base, remote, worktree, commits, required network actions, and cleanup consequence for each option. When a closure choice is already authorized, state the selected action and its consequences instead.

Do not choose option for user.

## 6. Push Branch And Pull Request Path

After explicit selection and explicit user authorization:

1. confirm named branch and committed verified state
2. confirm remote target
3. request network authorization when required
4. push workstream branch
5. create or update a pull request when explicit authorization allows it and support exists
6. record branch, remote, commit SHA, and pull-request result
7. keep the workstream runtime and worktree available for review fixes and integration
8. after final applicable verification, review acceptance, and expected-head confirmation, consume evidence from the owning runtime that its resources are retired or released, confirm no live process owns the worktree, then remove it only when cleanup is granted and safe

Do not merge local base first when pull request path is selected.

For remote PR integration, re-read provider PR state immediately before merge.
Verify PR number, base ref, head ref, expected head SHA, required checks,
review identity, and mergeability. Merge through the provider's PR operation by
that exact PR and expected head. If remote head or base differs, stop with
`reconciliation-required`; never replace remote PR merge with direct base
mutation. After merge, verify remote base head and record the result before
cleanup.

## 7. Local Fast-Forward Merge Path

After explicit selection:

1. locate worktree where base branch is checked out
2. verify base worktree is clean
3. compare verified base commit with current base
4. fetch or update base only with explicit network authorization
5. rerun required integration checks if base changed materially
6. merge from base worktree:

```powershell
git -C <base-worktree> merge --ff-only <lane-branch>
```

7. if fast-forward fails, stop with `reconciliation-required`
8. rerun required post-merge checks on base worktree
9. push base only with separate explicit authorization; an approved PR merge
   still requires the repository's normal review and merge controls

Never run `git checkout main` blindly inside workstream worktree.

## 8. Reconciliation Required

When fast-forward is impossible or conflicts exist, report:

- workstream branch and commit
- base branch and commit
- divergence cause
- exact conflicting or overlapping files when known
- smallest resolution option

Use the smallest evidence procedure that matches the risk. Safe local commits,
read-only fetches, clean fast-forwards, and bounded integrations without
overlap need current Git facts and focused checks only. When state is ambiguous,
content or ownership overlaps, or a destructive/reconciling action is proposed—
such as conflict resolution, stash apply or pop, reset, checkout restore,
worktree cleanup, deletion, or a rebase/merge that is not clean and bounded—
collect and show evidence for every overlapping file, including
tracked, untracked, ignored, conflict, and stash-only files:

- path and source state: base, workstream, current worktree, index, untracked, or stash ID
- blob or content hashes for each available source
- concise diff summary and diff stat for each differing source pair

Use read-only evidence commands as applicable:

```powershell
git diff --name-status <base>...<lane>
git diff --stat <base>...<lane>
git diff --summary <base>...<lane>
git diff --name-status
git diff --cached --name-status
git ls-files --others --ignored --exclude-standard
git stash show --name-status <stash-id>
git stash show --stat <stash-id>
git rev-parse <ref>:<path>
git hash-object -- <path>
```

Require explicit disposition for each listed file:

- **restore**: name exact source ref or stash version to restore
- **reconcile**: name intended combined result; stop for semantic choice
- **keep current**: preserve current worktree or index version
- **delete**: require explicit destructive confirmation for that path

Preserve every file without approved disposition. Identical names, matching paths,
timestamps, partial overlap, or later commits never prove a file is superseded.

Allowed proposals:

- rebase workstream onto base
- bounded non-fast-forward merge with justification
- revise implementation before integration

Require explicit approval before rebase, semantic conflict resolution, or non-fast-forward merge. Do not auto-resolve semantic conflicts.

After approved resolution, rerun affected verification before merge or push.

## 9. Stash Policy

Do not create stash by default. Never use stash-and-forget.

When explicitly authorized workstream-related stash is used or pre-existing workstream stash must be reconciled, record:

- stash entry ID
- reason and owned files
- apply or pop result
- resolved files
- verification rerun result
- whether workstream-related stash remains

Never run `git stash drop`, `git stash clear`, or `git stash pop` before every
affected file has approved disposition. Prefer `git stash apply` until disposition
approval and verification complete. Never run `git clean` before disposition approval.

Unrelated historical stashes remain untouched. Closure is blocked only by unresolved workstream-related stash.

## 10. Keep Path

When user selects keep:

- make no Git mutation
- report verified branch or detached state
- report workspace path and mechanism
- report commits and uncommitted state
- report next authorized action needed

## 11. Discard Path

Discard is destructive. Successful implementation verification is not a
precondition for abandoning work. Before action:

1. list exact commits, files, branch, and worktree affected
2. confirm nothing must be preserved
3. obtain explicit destructive confirmation
4. use native cleanup for native-managed workspace
5. use Git branch and worktree commands only for manually managed workspace

Never recursively delete worktree directory directly. Never discard unrelated changes or stashes.

## 12. Worktree Cleanup

Cleanup occurs only after selected Git disposition is complete, the owning
assignment/controller and relevant descendants/resources are retired, no live process owns the
worktree, all verification/debugging/recovery/handoff retention dependencies are
released, and exact cleanup authorization exists through explicit user
authorization. Timeout, silence, missing observation, or transport
failure is not proof of retirement.

- native-created workspace: use native cleanup tool
- manually created worktree: use `git worktree remove <path>` after clean-state and content confirmation
- stale metadata: use `git worktree prune` only after verifying entry is genuinely stale and authorization exists

Do not remove current active worktree, dirty worktree, unpushed required commits,
unknown-content worktree, or workspace needed for open reconciliation.

## 13. Final Closure Report

Report:

- selected action
- branch, base, remote, and worktree
- commit SHAs before and after action
- commit, push, pull-request, merge, or keep result
- pre-action and post-action verification commands and results
- stash reconciliation when applicable
- cleanup performed or intentionally deferred, including workspace disposition, retention reason, and next action when retained
- remaining risks and blockers
- final result: `closed`, `kept`, or `blocked`

## Stop Conditions

Stop when:

- verified state no longer matches repository
- required implementation remains
- unrelated dirty state blocks safe action
- base worktree is dirty
- branch is checked out elsewhere unexpectedly
- fast-forward is impossible
- conflict resolution needs semantic choice
- detached HEAD lacks approved branch destination
- network, credentials, or repository policy blocks selected action
- workstream-related stash remains unresolved
- overlapping file lacks approved disposition
- destructive confirmation is missing

## Red Flags

- automatically merging or pushing after verification
- assuming base branch is `main`
- assuming remote is `origin`
- checking out base inside workstream worktree without topology inspection
- pushing base when pull-request path was selected
- using stash to hide dirty state
- inferring a file is superseded
- dropping a stash or running `git clean` before per-file disposition approval
- deleting worktree directory directly
- cleaning native-managed workspace with manual Git commands
- treating publication as branch finishing
- skipping post-integration verification

## Integration

- `workspace-isolation` provides workspace identity and creation mechanism.
- `executing-work` completes implementation tasks.
- `verification-before-completion` produces the required `verified` handoff for
  durable General OS commitments; native project verification covers ordinary
  direct work.
- publication remains owned by repository publication workflow.
