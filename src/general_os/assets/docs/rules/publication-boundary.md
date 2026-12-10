# Publication Boundary Rule

Local implementation and verification do not publish by default. Routine
reversible local Git work—inspection, local branches, verified commits, and
read-only fetch—follows approved scope and repository workflow; it is not
publication. Push, merge, release, force operations, destructive cleanup,
conflict resolution, stash destruction, and worktree removal require explicit
authority and fresh Git evidence. Keep private governance, credentials,
runtime state, and unrelated repository contents out of public artifacts.

This document owns publication authorization policy. `.agents/skills/finishing-development-work/SKILL.md`
owns operational Git disposition and consumes this policy.
