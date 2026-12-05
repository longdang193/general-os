---
name: codex-chatgpt-web-review
description: Use when an authorized Orca controller needs an independent, read-only codebase review through the codex-chatgpt-web backend, especially for reviewing proposed changes or comparing reviewer profiles.
---

# ChatGPT Web Codebase Review Through Orca

Use `codex-chatgpt-web` as a Codex CLI agent backend for bounded, independent codebase reviews, only with OpenAI profiles through `codex -p openai`. This skill guides reviewer selection and the review handoff; [orca-orchestration](../orca-orchestration/SKILL.md) owns Orca preflight, dispatch, topology, worker lifecycle, and cleanup.

## Select a profile

Use one of the existing profiles from `agents/*.toml`:

- `chatgpt-web-review-3` is the default reviewer profile.
- `chatgpt-web-review-1` or `chatgpt-web-review-2` may be selected when the task explicitly requests them or when a comparison is useful.

Resolve the selected profile and pass its explicit facts through the Orca handoff. The profile registry owns each model and effort assignment; do not infer or copy those values into this skill. Use the existing Codex CLI OpenAI-provider setup. If the requested profile or model is unavailable, report that clearly instead of silently substituting another profile.

Do not launch all three profiles for an ordinary review. A comparison is useful only when the task calls for independent perspectives and Orca’s native guidance selects a suitable topology.

## Bound the review

Give the reviewer the normalized repository path, approved paths in scope, excluded or protected paths, the exact change or review scope, relevant base and head revisions when applicable, and the acceptance or risk questions. Ask it to inspect only the approved paths and leave files unchanged.

Request findings ordered by severity. Each finding should include the affected file and line, the observed behavior or evidence, and the concrete impact. Ask the reviewer to label uncertainty and separate confirmed defects from questions or suggestions. If it finds no issue, it should state what it inspected and any meaningful limits of the review.

Treat the review as evidence, not acceptance. The owning controller checks findings against current Git and source before acting on them. Do not embed Orca commands, runtime identifiers, polling, retries, or cleanup procedures here; follow the installed Orca guidance.
