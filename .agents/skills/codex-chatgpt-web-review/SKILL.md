---
name: codex-chatgpt-web-review
description: Use when assigning one or more ChatGPT Web models to perform an independent, read-only review of a GitHub revision.
---

# ChatGPT Web Code Review

Assign ChatGPT Web models directly as Codex agents. Set the requested model and reasoning effort on each agent; do not route reviews through CLI profiles or use a generic Orca worker as the reviewer. Orca may coordinate direct model assignments when selected; see [orca-orchestration](../orca-orchestration/SKILL.md).

## Assign reviewers

Use the model and effort requested by the user or review plan. For an independent comparison, assign one agent per requested model, concurrently, with the same review task and pinned revision. Do not invent profile names, look up review profiles in `agents/*.toml`, or substitute a different model without authorization.

## Format the review task

Turn the user's request into a clear, self-contained task covering the objective, pinned revision, scope, context, review criteria, constraints, output format, and source links. Preserve the user's intent, criteria, exact revision and URLs, and read-only boundary. Do not omit, broaden, reinterpret, or add requirements.

For a GitHub app review, begin each agent's task with `@GitHub` and include commit-pinned URLs for the in-scope files. Keep the same formatted task for all reviewers in a comparison.

Example:

User request: “Review commit `abc123...` for API compatibility in `src/api/`. Focus on pagination and authentication behavior. Do not edit files.”

Formatted task:

```text
@GitHub

Objective: Review the API changes for compatibility.
Pinned revision: <full commit SHA>
Scope: Read-only review of src/api/ at the pinned revision.
Review criteria: Check pagination and authentication behavior.
Constraints: Do not edit files.
Output: Findings ordered by severity, with file, line, evidence, and impact. State meaningful review limits.
Sources: <commit-pinned GitHub URLs for the in-scope files>
```

Keep the user's actual criteria and links when formatting a request; the example is only a layout guide.

## Publish before review

Ensure every in-scope file is present on GitHub at the pinned full commit SHA before assigning reviewers. If it is already there, no new publication is needed. Commit and push relevant local changes when needed, following the owning controller's publication authorization. The review agents remain read-only.

## Review and report

Bound each review to the pinned revision and approved paths. Request findings ordered by severity, with affected file and line, evidence, and impact. Ask reviewers to distinguish observed facts from recommendations and identify uncertainty or review limits.

Report each requested model and effort, agent status, findings, response location, and any actual launch or review failures. Treat findings as reviewer claims pending verification against source and Git. A failed agent attempt means no review findings were produced by that reviewer.
