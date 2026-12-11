---
name: github-browser-reviews
description: Use when a GitHub pull request needs browser-based inspection, review, or evidence through the supported GitHub browser flow.
---

# GitHub Browser Reviews

## Role

Use this skill only after the user explicitly invokes it by name or explicitly
requests the GitHub Browser Reviews workflow. It defines the preparation, request, and evidence
rules for a read-only review; it does not modify files, merge changes, or
replace repository ownership and branch controls.

## When to Use

Use only when the user explicitly requests this skill or workflow, for example:

- `$github-browser-reviews`;
- "Use the GitHub Browser Reviews skill";
- an equivalent explicit request naming this skill and asking for a GitHub browser-tab review.

Do not activate this skill merely because:

- a plan, code change, or pull request needs review;
- the task mentions GitHub or asks to open, review, or merge a pull request;
- the review can read a committed revision from GitHub.

Use the applicable review or pull-request skill instead when this skill was not
explicitly requested.

Do not use a local Windows path as the only review source. If the requested revision is
not available on GitHub, report `incomplete` or `blocked` instead of claiming
that the review inspected local state.

## Non-Negotiable Invariants

1. **Explicit-invocation invariant:** Do not use this skill unless the user
   explicitly requested it by name or explicitly requested its workflow.
2. **Publication invariant:** Review an exact revision already reachable from
   GitHub without mutation. If publication is needed, commit or push only
   after the owning Git disposition workflow establishes separate explicit
   authority; this review skill never grants publication authority.
3. **Revision invariant:** Resolve any requested branch to its current full
   commit SHA before preparing the review. Give the reviewer that exact SHA and
   a commit-pinned file URL; mutable branch URLs do not satisfy runner provenance.
4. **Browser invariant:** Prefer the standalone automatic dedicated TCP-CDP
   runner as the primary execution path. It launches only the repository-bound
   Chrome profile, attaches over TCP CDP, and invokes `@GitHub` through the
   visible UI. Owned Playwright profile mode is the secondary fallback. A
   pipe-backed Playwright MCP browser has no TCP CDP endpoint; do not attempt
   to attach the standalone CLI to it. Use ChromeDev only for session
   attachment or low-level diagnostics when the primary runner cannot operate.
5. **Model invariant:** Accept `GPT-5.6` as an input alias for canonical model ID `GPT-5.6-Sol`; also support `GPT-6` and `GPT-6.2`.
6. **Reasoning invariant:** Let the user select `Instant`, `Medium`, or `High`
   and preserve that choice in the review request.
7. **Scope invariant:** Keep the request read-only and identify the stable
   context, repository, revision, file path, and review question.
8. **Prompt invariant:** Include the exact revision and file URL in the prompt;
   do not require or validate a matching marker in the copied response.
9. **Privacy invariant:** Do not include credentials, environment values,
   private instructions, or unrelated repository contents in the request.
10. **Rerun-authorization invariant:** Do not rerun, retry, resubmit, or open a
    replacement for a requested GitHub review unless the user explicitly orders
    that review to be rerun. An incomplete, stale, interrupted, or inconclusive
    review is not permission to start another one.

### ChatGPT Web selector semantics

ChatGPT Web exposes a `Select ChatGPT model` button. Open it to reveal model
radio items and a `Power` thinking-effort control. The effort is displayed as
`Instant`, `Medium`, or `High`; use the control's left/right keys rather than
dragging the overlapping visual thumb. Record the selected model and effort
exactly as displayed.

Use the visible selected state as the authority. Treat model selection and
thinking effort as separate controls and verify them separately. A generic
`Locked`, `Usage limit reached`, or similar banner is unscoped evidence unless
the visible UI attaches it to a specific model item or the specific effort
control. Never attribute that banner to a model merely because it appears
near the model list, and never treat it as account-wide model unavailability.

For the requested model, verify the visible radio item's checked/selected
state and inspect only the same item's visible disabled, locked, or error
state. A click timeout, pointer interception, unchanged page, or failure to
click an overlapping control does not prove that the model is locked. If the
requested model remains visibly selectable but an unscoped banner is present,
record the banner as an unscoped selector warning and continue only when the
requested model and effort are both visibly verified. If either value is not
verified, report it as unverified or incomplete rather than guessing the
cause.

Wait up to 30 seconds for the visible model selector to become ready after the
composer appears. If it remains absent, report a blocked selection with
`MODEL_SELECTOR_NOT_READY` at the `readiness` stage and include final visible
evidence; do not dispatch.

## Review Procedure

### 1. Prepare the revision

Inspect the selected changes locally. If the exact revision is already
reachable from GitHub, record it and do not mutate Git. If publication is
needed, stop until the owning Git disposition workflow grants separate commit
and push authority; then record the repository, branch, commit, and file paths
used for review. The review request must identify the repository and exact
branch or commit, and the reviewed revision must be reachable from GitHub.

### 2. Select the model and reasoning level

Before opening the review, let the user choose one model and one reasoning
level. The supported choices are:

- `GPT-5.6`, `GPT-5.6-Sol`, `GPT-6`, or `GPT-6.2` (`GPT-5.6` normalizes to canonical ID `GPT-5.6-Sol`);
- `Instant`, `Medium`, or `High` response mode.

Use the bounded page helper to select the requested visible model and effort,
then verify both visible values before submission. A failed click, pointer
interception, unchanged page, or unscoped usage banner is not proof that a
model is locked. Do not use force-click loops, hidden DOM state, repeated
resubmissions, or automatic retries; stop as `incomplete` or `blocked` when
visible verification cannot be completed.

For repeatable browser automation, use the page-bound helper at
`scripts/select-review-model.mjs`:

```js
import { selectReviewModel } from "./scripts/select-review-model.mjs";

await selectReviewModel(page, {
  model: "GPT-6",
  effort: "High"
});
```

The helper accepts an existing authenticated Playwright `page`; it does not
launch a browser, authenticate, submit a review, inspect hidden state, or retry
indefinitely. If it cannot visibly confirm the requested model and effort, stop
the review as `incomplete` or `blocked`.

The helper owns the bounded navigation between the model and effort controls,
uses real Playwright hit-testing, and verifies the visible selected state. Keep
model labels separate from nearby status or usage-banner text.

For an explicitly authorized end-to-end prompt submission, use
`scripts/run-review-prompt.mjs`. It navigates an existing authenticated page
to ChatGPT, selects and verifies the model and effort, fills the prompt, and
submits it once. `openReviewTab(context)` and
`runReviewPromptInNewTab(context, options)` can create or reuse a review page
from an existing authenticated Playwright context; they do not launch a browser or
authenticate. The submission helper never retries or reruns a review request;
the completion helper only observes visible completion signals and returns the
  final visible assistant turn for the caller to record. When
  `existingConversationUrl` is supplied, the helper opens that conversation
  in the supplied/reused review page and runs the read-only observer instead; it never calls the
  submission path.

### Helper execution boundary

These `.mjs` helpers run in the Node/Playwright runner, not in the ChatGPT page
context. Do not import them from `page.evaluate` or another inline browser
snippet; page evaluation cannot resolve workspace modules. Load them through
the runner's file-backed entry point instead:

```js
import { runReviewPromptInNewTab } from "<loaded-skill-directory>/scripts/run-review-prompt.mjs";

const { page } = await runReviewPromptInNewTab(context, {
  model: "GPT-6",
  effort: "High",
  prompt: reviewPrompt
});
```

The runner must either launch the dedicated project profile directly with
visible Chrome, launch it over TCP CDP, or receive an already authenticated
Playwright `context`. The CLI's `--launch-cdp` mode launches Chrome with the
repository-bound profile and attaches to its endpoint. The CLI's
`--user-data-dir` mode launches the installed Chrome executable directly with
Playwright and does not use TCP CDP. Use one dedicated project profile such as
`~/.codex/profiles/github-review/<project>` and never the normal Chrome `User
Data` directory. The library helpers and `--cdp-endpoint` mode require the
caller to provide an existing context or endpoint.
Use a browser tool's `filename` or `sourcePath` option only when it supports
file-backed Node execution. If the helper cannot be loaded or the authenticated
context cannot be created or attached, report `incomplete` or `blocked`; do not
replace the helper with hidden DOM or network-state inspection. Prompt submission remains gated by the explicit user authorization required by this
skill.

Resolve the loaded skill directory once and set `SKILL_DIR` to that absolute
path; centrally deployed skills may not exist under the current repository.
For a standalone, repeatable Node invocation, use the ESM CLI entrypoint rather
than evaluating the `.mjs` module as a browser VM script. The primary mode
launches visible Chrome with TCP CDP and a dedicated authenticated profile:

```bash
node "$SKILL_DIR/scripts/run-review-prompt-cli.mjs" \
  --launch-cdp \
  --user-data-dir ~/.codex/profiles/github-review/<project> \
  --project-key <owner-repository> \
  --model GPT-6 \
  --effort High \
  --prompt-file <review-prompt.txt> \
  --repository <owner/repository> \
  --commit-sha <full-40-character-sha> \
  --review-url https://github.com/<owner>/<repo>/blob/<full-sha>/<path> \
  --output-dir <review-output-directory>
```

One normal invocation is one bounded review transaction. Single-review mode
requires `--repository`, `--commit-sha`, and at least one repeatable
`--review-url`. Every declared URL must be an HTTPS GitHub `/blob/` URL pinned
to the same full SHA and repository, and every GitHub blob URL in the prompt
must match that declared set. The CLI rejects unknown flags, missing
provenance, and invalid/default profile paths before browser setup.

For read-only verification of an already completed review, add
`--existing-conversation-url https://chatgpt.com/c/<id>`. The runner navigates
only to that conversation, waits for the capture interval, and copies the latest
visible response. It never
selects a model, fills a prompt, or submits a message. Its result records
`submission: "not_attempted"` and keeps the supplied conversation URL in
request provenance. `--model` and `--effort` are optional in this mode because
they are not used. Batch entries may use the equivalent
`existing_conversation_url` field and may omit `model` and `effort` for the same
reason.

The owned profile must end in the canonical, case-normalized project key
derived from the repository (`owner-repository`), and `--project-key` must
match that derived value. Use one dedicated profile per project, for example
`~/.codex/profiles/github-review/owner-repository`; never use the
normal Chrome `User Data` directory. This same repository/profile binding is
checked by direct library callers, not only by CLI parsing. Profile validation,
lease naming, and persistent-browser launch use the same physical filesystem
identity; existing symlink/junction aliases and aliases through the nearest
existing parent do not create a second lease identity.
The runner records the canonical repository and project key in
`.codex-review-profile.json` inside a newly created or empty dedicated profile.
An existing profile without that marker is treated as ambiguous and blocks with
operator-directed migration instructions; the runner never copies credentials,
renames profiles, or silently binds a legacy directory. A marker for another
repository also blocks, which prevents collisions such as `foo-bar/baz` and
`foo/bar-baz` from sharing one profile.

When the derived profile path does not exist, create the directory and verify
that it is empty before launching the runner. The runner may then create
`.codex-review-profile.json` with the repository and project-key binding. If
the path exists and is non-empty without a matching marker, stop as `blocked`;
do not delete contents, clear cookies, copy credentials, or adopt the profile
implicitly.

The runner performs one non-submitting authentication and challenge preflight for
the owned context, then checks composer readiness on each review page while
selecting and visibly verifying the requested model and effort. A successful
fill and nonempty composer precede one Send action; the control uses the runner's
bounded click timeout to become actionable. The runner does not require exact
rendered-text equality and never retries a send. A brief structural
acknowledgement may confirm dispatch; if it is unavailable, the transaction
remains ambiguous and continues to its scheduled capture. Fresh-thread capture
uses the canonical route from the owned tab as its conversation identity;
capture does not require user-turn text or count matching. Capture-only runs using an existing conversation
URL use a read-only preflight and do not require the composer. After the configured
capture delay, the runner reuses the page if it is already on the canonical
conversation URL; otherwise it navigates a page in the owned authenticated
context there, with up to 15 seconds for navigation. It then allows up to 15
seconds to extract visible assistant text before writing `response.md` plus
`result.json`.
When capture moves from one canonical conversation ID to another, extraction
starts only after direct document navigation completes. A navigation timeout
leaves the capture unavailable; it must not fall through to text in the old
document. Provisional-to-canonical promotion within the same review tab does not
trigger this cross-conversation rule.

This capture path intentionally does not verify response completeness, terminal
markers, revision evidence, review outcome, or semantic quality. It saves the
first nonempty assistant text found on the expected conversation without waiting
for repeated samples or a stable final turn. A fresh review uses its own tab and
thread, so capture does not repeat full-prompt matching against the rendered
conversation.
Read-only capture of an existing thread remains bound to its supplied URL. Partial, planning-only,
interrupted, and empty output are valid capture outcomes. Set
`no_assistant_output_visible: true` and write `no assistant output` only after
finding an assistant turn with empty text on the expected conversation. If no
assistant text could be extracted, keep the flag `null`, mark capture
incomplete, and record `no assistant text could be extracted from the expected
conversation at capture time` in `response.md`.
Cleanup status is recorded independently and does not erase a saved response.
`capture_interval_ms`
records the configured delay, and
`completion: "captured"` identifies a persisted capture transaction, not a
complete or semantically validated response.

The delay is configurable with `--reopen-interval <seconds>`; use `0` for an
immediate capture. Existing-conversation capture defaults to `0` when no delay
is supplied; submitted reviews retain the normal 300-second default. The delay
applies before reopening and is not an additional wait after the profile opens.
The profile must be reopened at the supplied conversation URL, not at ChatGPT
home or an unrelated tab. An externally
attached `--cdp-endpoint` context is not closed and reopened by the runner; it
navigates the capture page to the supplied conversation URL after the delay.
Browser authentication,
profile ownership, provenance, artifact persistence, and cleanup failures remain
enforced.

For a multi-model review driven by a Node controller, validate the complete
review list against one repository-derived project key before opening the
browser. Then keep the same transaction boundary: call the CLI module's
`openReviewContext(options)` once, and call
`runReviewBatch({ attached, reviews, outputDir, projectKey, repository })` from
the Node controller. The batch API defaults to the standard 300-second capture
delay and sequential mode; pass `reopenIntervalMs` and `mode: "parallel"` to
override those defaults. The batch API and transaction default to raw delayed
capture; semantic completion validation is an explicit opt-in. The Node controller must supply validated `projectKey` and
`repository`; the attached browser context cannot establish repository identity
safely. The standalone CLI validates each review's repository, full commit SHA,
and pinned URLs. The standalone CLI derives the project key from each validated
review's repository provenance. In standalone CLI mode, pass the canonical `--project-key` whenever using `--user-data-dir` (with or without `--launch-cdp`); omit it only when attaching through `--cdp-endpoint`. The CLI reserves that flag for owned-profile mode.
The standalone CLI also
accepts a manifest:

```json
{
  "reviews": [
    {
      "model": "GPT-5.6-Sol",
      "effort": "High",
      "prompt_file": "review-sol.txt",
      "repository": "<owner>/<repo>",
      "commit_sha": "<full-40-character-sha>",
      "review_urls": ["https://github.com/<owner>/<repo>/blob/<full-sha>/<path>"]
    },
    {
      "model": "GPT-6",
      "effort": "High",
      "prompt_file": "review-gpt6.txt",
      "repository": "<owner>/<repo>",
      "commit_sha": "<full-40-character-sha>",
      "review_urls": ["https://github.com/<owner>/<repo>/blob/<full-sha>/<path>"]
    }
  ]
}
```

Pass it as `--batch-file <reviews.json>` instead of the single-review flags.
Use `--mode sequential` (the default) to settle each manifest entry before
starting the next. Use `--mode parallel` to prepare and dispatch entries in
manifest order without waiting for generation: the first entry is dispatched
immediately and each later entry begins model selection after the preceding send
action returns and a short pacing gap (currently three seconds).
Composer readiness is established independently for each tab before waiting for
the model-selection slot. The next slot does not wait for full-prompt
reconstruction or generation. A failed Send attempt is classified before the
next slot is released; a shared-context failure stops later dispatches. A
review-scoped failure stays with that transaction, and independent authorized
reviews may continue after its capture attempt and cleanup. For the two-model
case, `GPT-5.6-Sol` at `High` is dispatched first, followed by `GPT-6` or
`GPT-6.2` at `High`. Parallel mode does not create replacement conversations,
resubmit requests, or switch profiles or browser contexts. Capture operations
remain serialized, but each capture navigates its own page directly to the
recorded conversation URL so one capture cannot close another model's page.
The configured capture delay is applied only once before each capture.

The runner validates every entry before opening the browser and uses one
authenticated context for the selected batch mode. Each model gets one fresh
review tab and a separate `run-*` directory. Response and result artifacts are
persisted before page cleanup, the shared context is closed once through the
batch owner, a JSON summary is printed, and the command returns nonzero if a
review is not `completed` or the shared context cannot be closed. Repeated
reviews with the same model use the same authenticated context; persistent-profile
mode holds an exclusive
  profile lease for the lifetime of the owned context, so overlapping launches
  fail before opening a second browser. Malformed, live, stale, or ambiguous
 ownership stays blocked for operator-confirmed recovery; the runner never
 deletes a stale lock based only on a PID, timestamp, or profile path, and
  release removes only the current lease token. Normal SIGINT/SIGTERM cleanup
makes a best-effort release when ownership remains provable. Selection and page-local failures carry an explicit scope. A clean,
review-scoped failure may let the batch continue to the next already-authorized
model after its capture attempt and cleanup; an ambiguous send is never retried.
A closed/disconnected page or browser, unknown shared-context health, or any
cleanup warning stops the shared batch. A missing or transient model option is not proof of unavailability,
 and the failed review is never silently switched to another model.
 Do not add a keep-open flag
 or a second browser lifecycle owner. A newly created tab that does not reach the
composer readiness state is page-local and review-scoped; failure to create a
 page or loss of the shared browser context remains shared-context scoped. If a
 send acknowledgement is ambiguous, preserve the owned page and any visible
 conversation/completion evidence before cleanup. A read-only existing-conversation
 verification that remains incomplete stops the batch: `not_dispatched` means
 that invocation sent nothing, not that the existing conversation is settled.
 Never send the prompt again. Batch summaries include requested,
transaction-started, submission-attempted, acknowledged, completed, failed, and
skipped entries. `attempted_count` means a review transaction allocated its run
and started; it does not count a partially allocated review that never reached
dispatch. Each result retains sanitized prompt hash, repository, full commit
SHA, and pinned review URL provenance.
  A failure writing the aggregate `batch-result.json` is recorded as an
  artifact-stage incomplete result without rewriting already-settled per-review
  artifacts.
  Batch validation completes before browser setup, so a malformed entry cannot
  consume a profile lease or open a partial batch. If run-directory allocation
  fails partway through a batch, every created run is finalized as blocked with
  `dispatch_state: not_dispatched` and the batch stops before browser setup. If
  an explicit CDP endpoint
  exposes multiple browser contexts, `--context-index` is required; the runner
  never silently chooses context `0`.
  Launch-owned TCP-CDP mode waits for a bootstrap page. It prefers the supplied
  initial URL, then a ChatGPT page, then the first page in the owned context;
  review transactions create their own tabs from that context.

Model-menu interaction uses a five-second UI action/transition timeout. Initial
model-menu opening remains ten seconds. The capture interval is independent of
those UI timeouts. A review is not durably marked `completed` until its owned page
cleanup and final result persistence succeed; if final persistence fails, the
last durable checkpoint remains non-terminal and the returned result is
`incomplete`.

When a TCP CDP endpoint is explicitly available, `--cdp-endpoint` remains an
exceptional attach mode and `--context-index` selects its browser context. The
normal personal submission path uses the dedicated project profile instead.
Before attaching, verify the endpoint and its targets explicitly:

```powershell
$cdpPort = 9222  # Example only; replace with an available explicit TCP port.
Invoke-RestMethod "http://localhost:$cdpPort/json/version"
Invoke-RestMethod "http://localhost:$cdpPort/json/list"
```

`/json/list` confirms the endpoint's tabs/targets; it is not a browser-context
index. Do not assume `--context-index 0`: use `0` only after verifying that the
endpoint exposes exactly one browser context, otherwise identify the intended
context and pass its actual index. The runner requires an explicit index when
multiple contexts are exposed. Do not launch a second Chrome process against
the same profile. Close the owned-profile process before the manual CDP launch,
or reuse the already-running process only when it was launched with the
verified endpoint.
CLI imports `run-review-prompt.mjs` through Node's ESM loader and submits
exactly once. It never authenticates
a profile for the user. A pipe-backed Playwright MCP browser cannot be used
with `--cdp-endpoint`; use the owned-profile mode or MCP directly.
`browser_run_code_unsafe` is not an ESM module runner; do not pass this CLI or
either `.mjs` helper to that VM as a raw file.

### Cloudflare or human-verification handoff

Before a review batch starts, if the owned profile visibly shows a startup
challenge and the composer is absent, the runner waits up to 15 seconds for the
composer. If the challenge remains, it restarts that same owned profile once
while retaining the profile lease, navigates the selected page to ChatGPT, then
waits up to 15 seconds for the composer. Startup cleanup remains installed
through the recovery attempt. A termination request cancels recovery; the same
startup owner finishes its current browser operation before cleaning up and
releasing the lease.
This adds no delay to normal startup, does not apply to capture-only or
externally attached contexts, and never runs after review transactions begin.
If startup still cannot proceed, the runner records the visible challenge or
unresolved composer state and stops. It does not submit or retry a prompt.

For challenge failures outside that bounded startup recovery, stop the attempt.
Do not repeatedly refresh, resubmit, clear cookies or site data, switch
profiles, use Incognito, or solve/bypass a CAPTCHA. The runner records challenge
evidence (including page title and challenge iframe URLs).

Use the no-CDP recovery below only as an operator handoff. Completing the
challenge in ordinary Chrome does not turn that browser into a runner session:
the CLI's direct `--user-data-dir` mode still launches a Playwright-controlled
persistent context without TCP CDP, and Cloudflare may assess that automated
context differently. Manual clearance may carry over through the profile's
cookies, but it is not guaranteed and is not a bypass. If the challenge returns
in the runner, report `blocked` or `incomplete`; do not keep retrying.

After manual recovery, explicitly confirm `logged in` and the normal composer,
then verify the exact profile path, repository/profile binding, requested model,
and reasoning effort. A `logged in` message or visible composer alone is
insufficient: the requested model and effort must be visibly confirmed,
separately, before submission.

#### No-CDP recovery

Prefer the direct visible-Chrome path when Cloudflare or Turnstile blocks the
TCP-CDP attempt. Stop the runner, close any Chrome process using the dedicated
profile, and launch the same profile without remote-debugging flags:

```powershell
$projectKey = "<owner-repository>"
$profile = "$env:USERPROFILE\.codex\profiles\github-review\$projectKey"

& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" `
  "--user-data-dir=$profile" `
  "https://chatgpt.com/"
```

Complete the human-verification check there and wait until the normal composer
is visible. Close that Chrome window before restarting the review with the same
review arguments, using `--user-data-dir $profile --project-key $projectKey` and
omitting both `--launch-cdp` and `--cdp-endpoint`. This is a bounded
pre-dispatch recovery attempt, not ordinary-Chrome control: the runner must
still acquire the profile lease and launch its own visible Playwright context,
and it must not run concurrently with another process using the same profile.
If the challenge loops in ordinary Chrome or returns in the runner, return
`blocked` or `incomplete` rather than retrying automatically.

Cloudflare documents that Turnstile and challenge behavior depends on browser,
network, and client-side signals; keep the dedicated profile on a stable,
non-VPN/non-proxy connection, allow JavaScript and cookies, and remove only
known extensions that interfere with challenge scripts. Do not repeatedly
reload or submit automated attempts to force a challenge through. These
operational mitigations reduce session churn but cannot guarantee acceptance.
Reference: <https://developers.cloudflare.com/cloudflare-challenges/troubleshooting/challenge-solve-issues/> and
<https://developers.cloudflare.com/turnstile/troubleshooting/testing/>.

#### Manual CDP recovery

If automatic launch fails, an operator may start the same derived dedicated
Chrome profile directly and attach through TCP CDP. Never reuse the normal
Chrome `User Data` directory or a different repository's profile. Use this
only after the automatic path fails and never attach to an unknown endpoint:

```powershell
$ownerRepo = "<owner>/<repo>"
$projectKey = $ownerRepo.ToLowerInvariant().Replace("/", "-")
$profile = "$env:USERPROFILE\.codex\profiles\github-review\$projectKey"

& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" `
  --user-data-dir="$profile" `
  --remote-debugging-port=0 `
  --remote-debugging-address=127.0.0.1 `
  https://chatgpt.com/
```

Read the profile-owned port and verify the same endpoint that will be passed to
the CLI before attaching:

```powershell
$port = [int](Get-Content "$profile\DevToolsActivePort" | Select-Object -First 1)
$endpoint = "http://127.0.0.1:$port"
Invoke-RestMethod "$endpoint/json/version"
Invoke-RestMethod "$endpoint/json/list"
```

Then use `--cdp-endpoint $endpoint` with the normal repository, full-SHA, and
pinned-URL provenance arguments. Do not replace the profile-owned endpoint with
another loopback address based only on a successful CDP response: a fixed-port
collision can expose an unrelated browser. This is an operator-owned fallback,
not a second normal browser lifecycle owner; do not use it for a pipe-backed
Playwright MCP browser.

### 3. Open the review

Run the automatic dedicated TCP-CDP path first to launch or control an
authenticated ChatGPT Web tab and invoke `@GitHub` through the visible UI. Use
owned Playwright profile mode only as the secondary fallback. If neither path
can create or use the required session, report `incomplete` or `blocked`; use
ChromeDev only for low-level diagnostics. Keep the browser request compact and
provide only the exact revision, read-only scope, stable context identifier,
and one review question.
Use visible page state as the authority for model, response mode, completion,
and interruption status; do not infer these from hidden DOM or transport
metadata.

Use this shape, with every GitHub URL pinned to the expected full commit SHA:

```text
@GitHub Review this exact file revision:
https://github.com/<owner>/<repo>/blob/<full-sha>/<path>

Scope: read-only review of the selected revision.
Context: <stable review or work-item identifier>
Model: <GPT-5.6|GPT-5.6-Sol|GPT-6|GPT-6.2>
Reasoning: <instant|medium|high>
Plan/source: <exact plan file and/or commit-pinned GitHub URL>
Question: <one precise review question>

Return findings ordered by severity and do not modify files.
```

### 4. Keep the request bounded

Keep the browser-tab request compact and provide only the exact revision,
read-only scope, stable context identifier, and one review question.

Do not refer to an "above plan" without naming the exact plan file and its
commit-pinned GitHub URL. Do not paste the current chat transcript, system or developer instructions,
tool schemas, environment blocks, attachments, or transport wrappers. Do not
include credentials. Do not include unrelated repository contents. Those are
outer execution context, not review input. If the request is too large, rebuild it
with the exact GitHub URL and the smallest sufficient scope; do not blindly
retry a bloated request.

### 5. Capture the visible response

The runner waits for `--reopen-interval` seconds, then reuses the page if it is
already on the existing conversation URL; otherwise it navigates the owned
profile directly to that URL. It allows up to 15 seconds for required navigation
and a separate up to 15 seconds to extract visible assistant text, then copies
whatever text it found. A valid
thread URL is required; if none is available, record
an incomplete capture without reopening ChatGPT home.
Treat `local-chatgpt:` route IDs as provisional; promote a later canonical
`/c/<id>` route from the owned fresh review tab before reopening. Do not use a
provisional route, ChatGPT home, or an unrelated thread as the capture URL. If no
canonical route is discovered, record an `incomplete` capture rather than
reopening a guessed destination.
It does not verify completeness, terminal markers, revision evidence, review
outcome, or semantic quality. Treat the captured text as raw model output. If no
assistant output is visible, record an incomplete capture. If the reopened page
is a different conversation, do not persist its visible output.

### 6. Handle unavailable revisions

Report `incomplete` or `blocked` when:

- the selected changes cannot be committed and pushed;
- the repository or revision is inaccessible to the reviewer;
- the review requires uncommitted local state;
- the reviewer cannot access the requested revision.

State the exact missing condition and do not substitute a local-only claim.

### 7. Rerun only on explicit order

Do not automatically rerun, retry, resubmit, or open a replacement request.
Capture mode intentionally accepts whatever is visible after the configured
delay; a partial response is not a reason to submit again.

## Evidence Checklist

Before reporting success, record:

- repository, intended branch, and exact commit;
- evidence that the exact reviewed revision is reachable on GitHub and its
  pinned reviewed URL; include push evidence only when separate publication
  was required and authorized;
- read-only scope, stable context identifier, and review question;
- the copied response and capture interval;
- any skipped checks or unavailable access.

## Separate Inspection And Runner Outcomes

A Computer Use failure while inspecting or attaching to a browser (for example,
`getApp` cannot verify an allowed URL) is evidence only about that inspection.
It does not establish that the review runner failed, stopped, or never submitted.

When a runner may have started, reconcile its terminal output with the durable
`batch-result.json` and each run's result and response artifacts before reporting
runner status. Report inspection status separately. If runner artifacts cannot
be reached, report runner status as unknown; do not infer failure from the GUI
inspection error. Do not retry or resubmit without explicit user authorization.

## Completion Result

Return `completed` when the requested prompt was submitted (or the existing
conversation was opened), the delayed capture settled, and artifacts and
cleanup succeeded. Return `incomplete` or `blocked` for browser, access,
provenance, persistence, or cleanup failures, including a capture that found no
assistant output or the wrong conversation. This status is an operational
result, not a quality or completeness judgment.
