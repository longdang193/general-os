---
name: brainstorming
description: Use when unresolved problem framing or design options need structured exploration before specification or implementation.
---
# Brainstorming Ideas Into Designs

<HARD-GATE>
While a material design choice remains unresolved, do not promote production
implementation before:
1. the design is presented
2. the user or owning controller approves it

Bounded disposable probes or prototypes are allowed when they directly answer
an unresolved design question. Label them as exploratory evidence, keep them
outside the approved implementation, and discard them when no longer needed.
</HARD-GATE>

## Role

This skill produces design artifacts only.

## Conditional References

- For unresolved material visual direction, interaction design, responsive behavior, or accessibility behavior, follow [`docs/rules/frontend-ui.md`](docs/rules/frontend-ui.md). `impeccable` and `ui-ux-pro-max` are optional external capabilities, not required dependencies; use one only when explicitly selected and available. Skip design-skill invocation for text-only design questions.
- Use `defining-work` only when a durable General OS coordination boundary is
  actually needed; otherwise return to the owning native workflow.
- Use `AGENTS.md` when ownership or publication boundaries are in scope.
- Source and tests establish observed behavior; the designated project
  specification establishes intended behavior. Investigate and reconcile
  conflicts rather than automatically favoring either.

## Artifact Boundaries

- Brainstorming owns problem exploration, options, trade-offs, recommendations, assumptions, and unresolved questions.
- When the user explicitly requests a persistent concept artifact, use
  [`docs/templates/concept-brief.md`](docs/templates/concept-brief.md). A Concept Brief is a lightweight,
  project-owned record of problem, value, concept, uncertainty, and decision;
  do not create it automatically or expand it into requirements or an
  implementation plan.
- When approved direction still needs prototype validation, contribute the
  exploratory evidence to the owning project specification or active OpenSpec
  change. Use `spec-drafting` when the destination project has no stronger
  specification owner and a precise contract is still needed; write to the
  designated project artifact rather than creating a second specification
  authority. Record a General OS strategic decision as the minimal decision or
  coordination record it actually needs.
- Approved behavior, interfaces, decisions, and invariants belong in the
  owning project specification. Use `defining-work` only when durable General
  OS coordination is actually needed; native runtimes own temporary execution
  planning. An
  implementation plan may retain concrete files, symbols, commands, and
  execution steps only when they are non-derivable durable boundaries or an
  explicitly requested handoff contract.

## Evidence Capability

State minimum capability and evidence before selecting a tool. Prefer native
source, tests, and repository inspection. Resolve unmet capabilities through
currently configured native tooling; optional tool failure never blocks safe
source-first design, but never replaces mandatory evidence.

## Brainstorming Process

<MUST-DO>
1. Establish context:
   - confirm objective, affected users, constraints, and known evidence
   - inspect relevant source, tests, and maintained documentation
   - separate observed facts from assumptions
   - ask only questions that could change option selection
2. Define the core problem:
   - state one primary problem
   - distinguish root causes from symptoms
   - identify the consequence of leaving the problem unchanged
   - stop and route to specification or planning when the design is already settled
3. Generate two or three materially different viable options:
   - include the smallest viable change and status quo when credible
   - reject options that violate known invariants or duplicate existing mechanisms
   - do not create alternatives that differ only in naming or document structure
4. Compare every option using the same criteria:
   - expected impact
   - complexity and maintenance cost
   - compatibility with the existing system
   - risks and reversibility
   - evidence or validation still needed
   - conditions where the option fits best
5. Recommend one direction:
   - explain why it wins against the alternatives
   - state accepted trade-offs
   - list assumptions and unresolved questions
   - prefer consolidated behavior; preserve special cases only when operationally necessary
   - keep the recommendation design-level, without file-by-file implementation sequencing
6. Present the current situation, core problem, options, comparison, recommendation, unresolved questions, and immediate next decision.
7. Ask the user to approve, revise, or reject the recommendation.
8. Do not create a report by default. If the user requests a detailed report:
   - write the report to a user-supplied or repository-owned design-artifact
     path; do not use the historical `docs/superpowers/plans/**` tree by
     default
   - link supporting files directly only when they materially help
9. Restate accepted recommendations in approved direct scope or a specification; do not treat the report as design truth.
10. Request approval before implementation planning when material design choices
remain unresolved or a plan is needed. Once an approved direct scope is clear,
do not require another brainstorming approval; local, reversible, design-clear
work may proceed without a saved spec or plan.
</MUST-DO>

## Output Paths

- specifications -> keep in the current task or an existing repository-owned path when requested
- detailed brainstorming reports -> a user-supplied or repository-owned
  design-artifact path

## Guardrails

- Keep this skill focused on design decisions.
- Avoid duplicating lifecycle policy text already defined in repository guidance.
- Do not auto-generate detailed report unless user explicitly asks for it after brainstorming output.
