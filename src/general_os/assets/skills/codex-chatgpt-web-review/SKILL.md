---
name: codex-chatgpt-web-review
description: Use when an authorized reviewer needs an independent, read-only GitHub review through the codex-chatgpt-web backend in a direct Codex CLI session, especially for pinned revisions or profile comparisons.
---

# ChatGPT Web GitHub Review Through Codex CLI

Use `codex-chatgpt-web` for bounded, read-only reviews through ChatGPT's GitHub app. This is a special direct Codex CLI review path, not normal Orca worker dispatch: start the selected CLI profile with the formatted review request as its initial task. Do not wrap the reviewer in an Orca worker or put its request in an Orca brief. The [orca-orchestration](../orca-orchestration/SKILL.md) skill applies only when Orca is independently selected for other work.

## Select a profile

Use one of the existing profiles from `agents/*.toml`:

- `chatgpt-web-review-3` is the default reviewer profile.
- `chatgpt-web-review-1` or `chatgpt-web-review-2` may be selected when the task explicitly requests them or when a comparison is useful.

Resolve the selected profile from the review repository's `agents/*.toml`. Use the existing OpenAI Codex CLI setup and pass that profile's explicit model and effort to the direct session. The registry owns those values; do not infer or copy assignments into this skill. A locally installed named CLI profile may be used only when its model and effort match the resolved registry entry. If the semantic profile is missing or unavailable, report that instead of substituting another profile.

Do not launch all three profiles for an ordinary review. Start separate direct CLI sessions for multiple reviewers only when the task calls for independent perspectives or comparison; otherwise select one profile.

## Format the review task

Before starting the session, turn the user's request into a clear, self-contained review
task. Organize it under the relevant headings: objective, pinned revision,
scope, context, review questions or criteria, constraints, output format, and
source links. Preserve the user's intent, exact revision and URLs, requested
checks, and read-only boundary. Reorganize for clarity; do not silently omit,
broaden, reinterpret, or add requirements. Keep profile/model facts sourced
from `agents/*.toml`; do not infer them from task wording.

Use the formatted request as the direct Codex CLI session's initial prompt. For
a ChatGPT GitHub app review, begin the prompt with `@GitHub` and include the
commit-pinned artifact URLs. Do not include Orca worker bootstrap text or an
`orca ... brief` instruction. If the GitHub app is unavailable, report the
blocker without silently switching to local-code review.

Example:

User request: “Review this pinned OpenSpec change against the target architecture. Check F01–F12 coverage, rollback gates, artifact scope, and whether tasks verify acceptance. Do not edit files.”

Formatted request:

```text
@GitHub Review this exact change revision: <full commit URL>

Scope: Read-only review of the OpenSpec artifacts at this revision.
Context: <stable review identifier>
Compare against: <user-provided target architecture>
Check: F01–F12 coverage, rollback gates, artifact scope, and task-to-acceptance verification.
Return: Concrete gaps, contradictions, or unjustified scope changes ordered by severity, with artifact path and section.
Constraint: Do not edit files.
Pinned artifacts: <commit-pinned artifact URLs from the user>
```

Keep the user's criteria intact when filling the fields; placeholders identify
information to carry over, not permission to invent it.

## Publish before review

Commit and push the relevant changes before review so the `@GitHub` request
can inspect the intended content at a pinned full commit SHA. If that revision
is already reachable from GitHub, no new publication is needed. Pushing local
changes still requires the owning controller's publication authorization;
without it, request authorization before dispatch rather than reviewing stale
or different remote content. The reviewer itself remains read-only.

## Bound the review

Give the reviewer the normalized repository path, approved paths in scope, excluded or protected paths, the exact change or review scope, relevant base and head revisions when applicable, and the acceptance or risk questions. Ask it to inspect only the approved paths and leave files unchanged.

Request findings ordered by severity. Each finding should include the affected file and line, the observed behavior or evidence, and the concrete impact. Ask the reviewer to label uncertainty and separate confirmed defects from questions or suggestions. If it finds no issue, it should state what it inspected and any meaningful limits of the review.

Treat the review as evidence, not acceptance. The owning controller checks findings against current Git and source before acting on them. Keep Orca commands, runtime identifiers, polling, retries, and cleanup procedures out of the direct review prompt.
