#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { basename, dirname, join, relative, resolve } from "node:path";

import {
  captureReviewResponse,
  captureVisibleEvidence,
  extractConversationIdentity,
  runReviewPromptInNewTab,
  preflightAuthenticatedContext,
  preflightCaptureContext,
  hasVisibleStartupChallenge,
  ensureChatGPTPage,
  navigateToConversation,
  AMBIGUOUS_DISPATCH_TIMEOUT_MS,
  CAPTURE_PAGE_READY_TIMEOUT_MS,
  COMPLETION_TIMEOUT_MS,
  PROFILE_REOPEN_INTERVAL_MS,
  normalizeExistingConversationUrl,
  waitForReviewCompletion,
  isResponseContentReady,
} from "./run-review-prompt.mjs";
import {
  SUPPORTED_EFFORTS,
  SUPPORTED_MODELS,
  normalizeModel,
} from "./select-review-model.mjs";

const DEFAULT_CONTEXT_INDEX = 0;
const DEFAULT_CDP_PORT = 9222;
const CDP_STARTUP_TIMEOUT_MS = 15000;
const CDP_POLL_INTERVAL_MS = 100;
const PROCESS_EXIT_TIMEOUT_MS = 5000;
const STARTUP_CHALLENGE_WAIT_MS = 15000;
const DEFAULT_OUTPUT_DIR = "review-output";
const SUPPORTED_BATCH_MODES = new Set(["sequential", "parallel"]);
const PROFILE_LEASE_SUFFIX = ".codex-review-profile.lock";
const PROFILE_BINDING_FILE = ".codex-review-profile.json";
const PROJECT_PROFILE_MARKER = "github-review";
const VALUE_ARGUMENTS = new Set([
  "--cdp-endpoint",
  "--cdp-port",
  "--commit-sha",
  "--context-index",
  "--effort",
  "--model",
  "--output-dir",
  "--prompt-file",
  "--reopen-interval",
  "--project-key",
  "--repository",
  "--review-url",
  "--existing-conversation-url",
  "--batch-file",
  "--mode",
  "--user-data-dir",
]);
const USAGE = "Usage: node run-review-prompt-cli.mjs (--launch-cdp --user-data-dir <path> --project-key <owner-repository> | --user-data-dir <path> --project-key <owner-repository> | --cdp-endpoint <url>) (--model <GPT-5.6|GPT-5.6-Sol|GPT-6|GPT-6.2> --effort <Instant|Medium|High> --prompt-file <path> --repository <owner/repository> --commit-sha <sha> --review-url <url>... [--existing-conversation-url <url>] | --prompt-file <path> --repository <owner/repository> --commit-sha <sha> --review-url <url>... --existing-conversation-url <url>) | --batch-file <path>) [--mode <sequential|parallel>] [--cdp-port <port>] [--output-dir <path>] [--context-index <number>] [--reopen-interval <seconds>]";
const FLAG_ARGUMENTS = new Set(["--launch-cdp"]);
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/i;
const GITHUB_BLOB_URL_PATTERN = /https:\/\/github\.com\/[^\s<>"']+/gi;

function usageError(message) {
  throw new Error(`${message}\n${USAGE}`);
}
export function parseArguments(argv) {
  const argumentsByName = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("--")) usageError(`Unexpected argument: ${argument}`);
    if (!FLAG_ARGUMENTS.has(argument) && !VALUE_ARGUMENTS.has(argument)) usageError(`Unknown argument: ${argument}`);
    if (FLAG_ARGUMENTS.has(argument)) {
      if (argumentsByName.has(argument)) usageError(`Duplicate argument: ${argument}`);
      argumentsByName.set(argument, true);
      continue;
    }

    const value = argv[index + 1];
    if (!value || value.startsWith("--")) usageError(`Missing value for argument: ${argument}`);
    if (argument === "--review-url") {
      const reviewUrls = argumentsByName.get(argument) || [];
      reviewUrls.push(value);
      argumentsByName.set(argument, reviewUrls);
    } else {
      if (argumentsByName.has(argument)) usageError(`Duplicate argument: ${argument}`);
      argumentsByName.set(argument, value);
    }
    index += 1;
  }

  const cdpEndpoint = argumentsByName.get("--cdp-endpoint");
  const cdpPortValue = argumentsByName.get("--cdp-port");
  const commitSha = argumentsByName.get("--commit-sha");
  const userDataDir = argumentsByName.get("--user-data-dir");
  const model = normalizeModel(argumentsByName.get("--model"));
  const effort = argumentsByName.get("--effort");
  const promptFile = argumentsByName.get("--prompt-file");
  const projectKey = argumentsByName.get("--project-key");
  const repository = argumentsByName.get("--repository");
  const reviewUrls = argumentsByName.get("--review-url") || [];
  const existingConversationUrl = argumentsByName.get("--existing-conversation-url");
  const batchFile = argumentsByName.get("--batch-file");
  const modeValue = argumentsByName.get("--mode");
  const contextIndexValue = argumentsByName.get("--context-index");
  const reopenIntervalValue = argumentsByName.get("--reopen-interval");
  const launchCdp = argumentsByName.has("--launch-cdp");
  const outputDir = argumentsByName.get("--output-dir") || DEFAULT_OUTPUT_DIR;

  if (!cdpEndpoint && !userDataDir) usageError("Missing one of: --cdp-endpoint or --user-data-dir");
  if (cdpEndpoint && userDataDir) usageError("Use only one of: --cdp-endpoint or --user-data-dir");
  if (launchCdp && !userDataDir) usageError("--launch-cdp requires --user-data-dir");
  if (launchCdp && cdpEndpoint) usageError("--launch-cdp cannot be combined with --cdp-endpoint");
  if (userDataDir && !projectKey) usageError("Missing required argument: --project-key for --user-data-dir");
  if (cdpEndpoint && projectKey) usageError("--project-key requires --user-data-dir");
  if (!launchCdp && cdpPortValue !== undefined) usageError("--cdp-port requires --launch-cdp");
  if (userDataDir) argumentsByName.set("--user-data-dir", validateProjectProfilePath(userDataDir));
  if (!cdpEndpoint && contextIndexValue !== undefined) usageError("--context-index requires --cdp-endpoint");
  if (batchFile && (model || effort || promptFile || repository || commitSha || reviewUrls.length > 0 || existingConversationUrl)) {
    usageError("Single-review arguments cannot be combined with --batch-file");
  }
  const mode = (modeValue || "sequential").toLowerCase();
  if (!SUPPORTED_BATCH_MODES.has(mode)) usageError(`Unsupported batch mode: ${modeValue}`);
  if (!batchFile && modeValue !== undefined) usageError("--mode requires --batch-file");
  if (!batchFile && !existingConversationUrl && !model) usageError("Missing required argument: --model");
  if (!batchFile && !existingConversationUrl && !effort) usageError("Missing required argument: --effort");
  if (!batchFile && !existingConversationUrl && !promptFile) usageError("Missing required argument: --prompt-file");
  if (model && !SUPPORTED_MODELS.has(model)) usageError(`Unsupported model: ${model}`);
  if (effort && !SUPPORTED_EFFORTS.has(effort)) usageError(`Unsupported effort: ${effort}`);
  if (!batchFile && !repository) usageError("Missing required argument: --repository");
  if (!batchFile && !commitSha) usageError("Missing required argument: --commit-sha");
  if (!batchFile && reviewUrls.length === 0) usageError("Missing required argument: --review-url");
  const normalizedExistingConversationUrl = existingConversationUrl === undefined
    ? undefined
    : normalizeExistingConversationUrl(existingConversationUrl);

  const contextIndex = contextIndexValue === undefined ? DEFAULT_CONTEXT_INDEX : Number(contextIndexValue);
  if (!Number.isInteger(contextIndex) || contextIndex < 0) usageError(`Invalid context index: ${contextIndexValue}`);
  const cdpPort = cdpPortValue === undefined ? 0 : Number(cdpPortValue);
  const reopenIntervalProvided = reopenIntervalValue !== undefined;
  const reopenIntervalSeconds = reopenIntervalValue === undefined
    ? (existingConversationUrl ? 0 : PROFILE_REOPEN_INTERVAL_MS / 1000)
    : Number(reopenIntervalValue);
  if (cdpPortValue !== undefined && (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535)) usageError(`Invalid CDP port: ${cdpPortValue}`);
  if (!Number.isInteger(reopenIntervalSeconds) || reopenIntervalSeconds < 0) usageError(`Invalid reopen interval: ${reopenIntervalValue}`);

  return {
    cdpEndpoint,
    cdpPort,
    reopenIntervalMs: reopenIntervalSeconds * 1000,
    reopenIntervalProvided,
    cdpPortProvided: cdpPortValue !== undefined,
    contextIndex,
    contextIndexProvided: contextIndexValue !== undefined,
    commitSha,
    effort,
    model,
    mode,
    batchFile,
    outputDir,
    promptFile,
    projectKey,
    launchCdp,
    repository,
    reviewUrls,
    existingConversationUrl: normalizedExistingConversationUrl,
    userDataDir: userDataDir ? resolve(userDataDir) : undefined,
  };
}
export function deriveProjectKey(repository) {
  if (typeof repository !== "string") throw new Error("repository must be an owner/repository identifier");
  const match = repository.trim().match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!match) throw new Error("repository must use the owner/repository form");
  return `${match[1]}-${match[2]}`.toLowerCase();
}
function normalizeUrlCandidate(value) {
  return value.replace(/[),.;:!?]+$/g, "");
}

export function normalizeGitHubBlobUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw new Error("review URLs must be non-empty strings");
  const candidate = normalizeUrlCandidate(value.trim());
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (error) {
    throw new Error(`Invalid GitHub review URL: ${value}`, { cause: error });
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com" || segments.length < 5 || segments[2] !== "blob" || !segments[3] || !segments.slice(4).join("/")) {
    throw new Error(`Review URL must be a commit-pinned GitHub blob URL: ${value}`);
  }
  if (!FULL_SHA_PATTERN.test(segments[3])) throw new Error(`Review URL must contain a full commit SHA: ${value}`);
  return `https://github.com/${segments[0].toLowerCase()}/${segments[1].toLowerCase()}/blob/${segments[3].toLowerCase()}/${segments.slice(4).join("/")}`;
}

export function extractPromptGitHubBlobUrls(prompt) {
  if (typeof prompt !== "string") return [];
  return [...prompt.matchAll(GITHUB_BLOB_URL_PATTERN)]
    .flatMap((match) => match[0].split(/\]\(\s*(?=https:\/\/github\.com\/)/i))
    .map((value) => normalizeUrlCandidate(value.trim()))
    .filter((value) => value.includes("/blob/"));
}

export function validateReviewProvenance({ repository, commitSha, reviewUrls, prompt, requirePrompt = true }) {
  const normalizedRepository = typeof repository === "string" ? repository.trim().toLowerCase() : "";
  const repositoryMatch = normalizedRepository.match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!repositoryMatch) throw new Error("repository must use the owner/repository form");
  if (!FULL_SHA_PATTERN.test(commitSha || "")) throw new Error("commit_sha must be a full 40-character hexadecimal SHA");
  const normalizedSha = commitSha.toLowerCase();
  if (!Array.isArray(reviewUrls) || reviewUrls.length === 0) throw new Error("review_urls must contain at least one pinned GitHub URL");

  const normalizedUrls = [...new Set(reviewUrls.map(normalizeGitHubBlobUrl))];
  for (const url of normalizedUrls) {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (`${segments[0]}/${segments[1]}` !== normalizedRepository || segments[3] !== normalizedSha) {
      throw new Error(`Review URL does not match repository or commit SHA: ${url}`);
    }
  }

  if (requirePrompt) {
    if (typeof prompt !== "string" || (!prompt.includes(commitSha) && !prompt.includes(normalizedSha))) {
      throw new Error("Prompt must contain the declared full commit SHA");
    }
    const promptUrls = extractPromptGitHubBlobUrls(prompt).map(normalizeGitHubBlobUrl);
    if (promptUrls.length === 0) throw new Error("Prompt must contain at least one commit-pinned GitHub blob URL");
    const declaredSet = new Set(normalizedUrls);
    for (const url of promptUrls) {
      if (!declaredSet.has(url)) throw new Error(`Prompt contains an undeclared or conflicting review URL: ${url}`);
    }
    for (const url of normalizedUrls) {
      if (!promptUrls.includes(url)) throw new Error(`Declared review URL is missing from the prompt: ${url}`);
    }
  }

  return {
    repository: `${repositoryMatch[1]}/${repositoryMatch[2]}`,
    commitSha: normalizedSha,
    reviewUrls: normalizedUrls,
    projectKey: deriveProjectKey(`${repositoryMatch[1]}/${repositoryMatch[2]}`),
  };
}

export function hasRevisionEvidence(response, { commitSha, reviewUrls } = {}) {
  if (typeof response !== "string" || !response.trim()) return false;
  const responseLines = response.split(/\r?\n/);
  const accessFailureLanguage = responseLines.some((line) => /^\s*(?:[-*]\s*)?(?:(?:i|we)\s+(?:could not|couldn't|cannot|can't|am unable to|are unable to|do not|don't)\s+(?:access|review|inspect|load|read)|(?:could not|unable to|not able to|cannot|can't)\s+(?:access|review|inspect|load|read)|(?:i|we)\s+(?:do not|don't)\s+have access)\b/i.test(line));
  const unapprovedReviewLanguage = /\b(?:review|assessment|analysis|inspection|verification|conclusion|result|status|decision)\b[^\r\n.]{0,80}\b(?:not|never|not yet|pending)\s+approved\b|\b(?:not|never|not yet|pending)\s+approved\b[^\r\n.]{0,80}\b(?:review|assessment|analysis|inspection|verification|conclusion|result|status|decision)\b/i.test(response);
  if (accessFailureLanguage || unapprovedReviewLanguage) return false;
  const reviewStateFailureLanguage = /\b(?:review|assessment|analysis|inspection|verification)\s+(?:has\s+)?(?:not|never)\s+(?:started|begun|completed)\b|\b(?:i|we)\s+(?:have\s+not|haven't)\s+(?:inspected|reviewed|verified|checked|read|examined|analyzed|analysed|investigated|compared|looked at|confirmed)\b|\b(?:i|we)\s+(?:still\s+)?(?:need\s+to|may|might)\s+(?:inspect|review|check|read|examine|analy[sz]e|investigate|compare|look(?:\s+at)?|verify|confirm)\b|\b(?:i|we)(?:\s+(?:will)|\s*'ll)\s+(?:report|inspect|review|check|verify|confirm|determine|assess)\b/i;
  const severityPattern = /(?:\[[Pp][0-3]\]|\bP[0-3]\b|\b(?:critical|high|medium|low)\s*\(P[0-3]\)|\bseverity\s*:\s*(?:\[[Pp][0-3]\]|\bP[0-3]\b|\b(?:critical|high|medium|low)\b)\s*[-:—;]\s*\S|^\s*(?:(?:[-*]|\d+[.)])\s+)?(?:critical|high|medium|low)\b(?=\s*(?:[-:—]|$)))/i;
  const conclusiveSeverity = response.split(/\r?\n/).some((line) => severityPattern.test(line)
    && !/\b(?:will|'ll|pending|tentative|provisional|to be confirmed|not yet)\b/i.test(line)
    && !/\b(?:confidence|risk\s+(?:level|assessment|score|rating)|review plan|planning|approach|strategy|suspected|expected|not started|needs?\s+(?:investigation|verification)|(?:still\s+)?needs?\s+to\s+(?:inspect|review|check|read|examine|analy[sz]e|investigate|compare|look(?:\s+at)?|verify|confirm)|(?:haven't|have\s+not)\s+(?:inspected|reviewed|verified|checked|read|examined|analyzed|analysed|investigated|compared|looked at|confirmed))\b/i.test(line));
  const normalizedResponse = response.toLowerCase();
  let revisionMarkerFound = typeof commitSha === "string" && commitSha && normalizedResponse.includes(commitSha.toLowerCase());
  for (const reviewUrl of reviewUrls || []) {
    try {
      const segments = new URL(reviewUrl).pathname.split("/").filter(Boolean).slice(3);
      const marker = decodeURIComponent(segments.join("/")).toLowerCase();
      if (marker && normalizedResponse.includes(marker)) revisionMarkerFound = true;
    } catch {
      continue;
    }
  }
  if (!revisionMarkerFound) return false;
  const outcome = /\bno (?:actionable )?(?:findings?|issues?|defects?|vulnerabilities?|concerns?)\b(?!\s+(?:yet|pending|tbd|so far|to be|until|will|next)\b)|\b(?:changes requested|request changes|review complete|approved)\b/i.test(response)
    || conclusiveSeverity;
  return outcome && !reviewStateFailureLanguage.test(response);
}

function resolveExistingConversationUrl(review, index) {
  const snake = review.existing_conversation_url;
  const camel = review.existingConversationUrl;
  const normalizedSnake = snake === undefined ? undefined : normalizeExistingConversationUrl(snake);
  const normalizedCamel = camel === undefined ? undefined : normalizeExistingConversationUrl(camel);
  if (normalizedSnake !== undefined && normalizedCamel !== undefined && normalizedSnake !== normalizedCamel) {
    throw new Error(`Review ${index + 1} has conflicting existing conversation URL aliases`);
  }
  return normalizedSnake ?? normalizedCamel;
}

function canonicalProfilePath(userDataDir) {
  let currentPath = resolve(userDataDir);
  const missingSegments = [];
  while (!existsSync(currentPath)) {
    const parentPath = dirname(currentPath);
    if (parentPath === currentPath) return currentPath;
    missingSegments.unshift(basename(currentPath));
    currentPath = parentPath;
  }
  const resolvedExistingPath = (realpathSync.native || realpathSync)(currentPath);
  return resolve(resolvedExistingPath, ...missingSegments);
}

export function validateProjectProfilePath(userDataDir, expectedProjectKey) {
  if (typeof userDataDir !== "string" || !userDataDir.trim()) {
    usageError("--user-data-dir must point to a dedicated project profile");
  }

  const profilePath = canonicalProfilePath(userDataDir);
  const segments = profilePath.split(/[\\/]+/).filter(Boolean);
  const markerIndex = segments.findIndex((segment) => segment.toLowerCase() === PROJECT_PROFILE_MARKER);
  const normalProfile = segments.some((segment) => {
    const normalized = segment.toLowerCase();
    return normalized === "user data" || normalized === "default" || /^profile \d+$/.test(normalized);
  });

  if (markerIndex < 0 || markerIndex === segments.length - 1) {
    if (normalProfile) usageError("--user-data-dir must resolve to a dedicated github-review/<project> profile, not the normal Chrome profile");
    usageError("--user-data-dir must resolve to a dedicated github-review/<project> profile");
  }
  if (expectedProjectKey && basename(profilePath).toLowerCase() !== expectedProjectKey.toLowerCase()) {
    usageError(`--user-data-dir terminal directory must match project key: ${expectedProjectKey}`);
  }

  return profilePath;
}

async function bindProfileIdentity(profilePath, repository, projectKey) {
  const bindingPath = join(profilePath, PROFILE_BINDING_FILE);
  const expected = {
    repository: repository.toLowerCase(),
    project_key: projectKey.toLowerCase(),
  };

  try {
    const binding = JSON.parse(await readFile(bindingPath, "utf8"));
    if (binding?.repository !== expected.repository || binding?.project_key !== expected.project_key) {
      throw new Error(`Profile identity does not match repository ${repository}: ${profilePath}`);
    }
    return;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let entries = [];
  if (existsSync(profilePath)) {
    try {
      entries = await readdir(profilePath);
    } catch (error) {
      throw new Error(`Could not inspect the dedicated review profile: ${profilePath}`, { cause: error });
    }
  }
  if (entries.length > 0) {
    throw new Error(`Profile identity is unbound or ambiguous: ${profilePath}; create ${PROFILE_BINDING_FILE} with repository ${expected.repository} and project_key ${expected.project_key} after operator verification`);
  }

  await mkdir(profilePath, { recursive: true });
  try {
    await writeFile(bindingPath, `${JSON.stringify(expected, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const binding = JSON.parse(await readFile(bindingPath, "utf8"));
    if (binding?.repository !== expected.repository || binding?.project_key !== expected.project_key) {
      throw new Error(`Profile identity does not match repository ${repository}: ${profilePath}`);
    }
  }
}

export function createResult(options) {
  const prompt = typeof options.prompt === "string" ? options.prompt : "";
  const promptHash = prompt ? createHash("sha256").update(prompt, "utf8").digest("hex") : null;
  const existingConversationUrl = options.existingConversationUrl || null;
  return {
    status: "running",
    run_id: options.runId || null,
    model_requested: options.model,
    model_verified: null,
    effort_requested: options.effort,
    effort_verified: null,
    transaction_started: false,
    submission_attempted: false,
    submission: "not_started",
    dispatch_state: "not_dispatched",
    completion: "not_started",
    conversation_url: null,
    conversation_id: null,
    last_visible_conversation_url: null,
    last_visible_conversation_id: null,
    assistant_message_id: null,
    assistant_turn_index: null,
    response_path: null,
    partial_response_path: null,
    response_capture: "none",
    capture_status: "not_started",
    no_assistant_output_visible: null,
    cleanup_status: "not_started",
    cleanup_warning: null,
    response_cleanup_warning: null,
    stale_response_cleanup_error: null,
    content_evidence_unconfirmed: false,
    capture_interval_ms: options.reopenIntervalMs ?? null,
    failure_code: null,
    failure_scope: null,
    failure_stage: null,
    failure_reason: null,
    visible_evidence: null,
    review_index: options.reviewIndex ?? null,
    request_provenance: {
      prompt_file: options.promptFile || null,
      prompt_sha256: promptHash,
      repository: options.repository || null,
      commit_sha: options.commitSha || null,
      review_urls: Array.isArray(options.reviewUrls) ? [...options.reviewUrls] : [],
      existing_conversation_url: options.existingConversationUrl || null,
    },
  };
}

export async function createRunOutputDirectory(parentDir) {
  const parent = resolve(parentDir);
  await mkdir(parent, { recursive: true });
  const outputDir = await mkdtemp(join(parent, "run-"));
  return { outputDir, runId: basename(outputDir) };
}


export async function atomicWrite(filePath, content, {
  write = writeFile,
  move = rename,
  remove = rm,
  makeTempId = randomUUID,
  sleep = (delayMs) => new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs)),
} = {}) {
  const tempPath = `${filePath}.${process.pid}.${makeTempId()}.tmp`;
  try {
    await write(tempPath, content, "utf8");
    for (let attempt = 0; ; attempt += 1) {
      try {
        await move(tempPath, filePath);
        break;
      } catch (error) {
        if (!new Set(["EPERM", "EACCES", "EBUSY"]).has(error?.code) || attempt >= 2) throw error;
        await sleep(25 * (attempt + 1));
      }
    }
  } finally {
    await remove(tempPath, { force: true }).catch(() => {});
  }
}

export async function writeResult(outputDir, result) {
  await atomicWrite(join(outputDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

export async function readBatchReviews(batchFile) {
  const manifestPath = resolve(batchFile);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new Error(`Could not read batch manifest ${manifestPath}: ${errorMessage(error)}`);
  }

  if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.reviews) || manifest.reviews.length === 0) {
    throw new Error("Batch manifest must contain a non-empty reviews array");
  }

  return Promise.all(manifest.reviews.map(async (review, index) => {
    if (!review || typeof review !== "object") {
      throw new Error(`Batch review ${index + 1} must be an object`);
    }
    const existingConversationUrl = resolveExistingConversationUrl(review, index);
    const model = normalizeModel(review.model);
    if (model !== undefined && model !== null && !SUPPORTED_MODELS.has(model)) {
      throw new Error(`Batch review ${index + 1} has unsupported model: ${review.model}`);
    }
    if (review.effort !== undefined && review.effort !== null && !SUPPORTED_EFFORTS.has(review.effort)) {
      throw new Error(`Batch review ${index + 1} has unsupported effort: ${review.effort}`);
    }
    if (!existingConversationUrl && !SUPPORTED_MODELS.has(model)) {
      throw new Error(`Batch review ${index + 1} must provide a supported model`);
    }
    if (!existingConversationUrl && !SUPPORTED_EFFORTS.has(review.effort)) {
      throw new Error(`Batch review ${index + 1} must provide a supported effort`);
    }
    if (!existingConversationUrl && (typeof review.prompt_file !== "string" || !review.prompt_file.trim())) {
      throw new Error(`Batch review ${index + 1} must provide prompt_file`);
    }

    const promptFile = typeof review.prompt_file === "string" && review.prompt_file.trim()
      ? resolve(dirname(manifestPath), review.prompt_file)
      : null;
    let prompt = "";
    if (promptFile) {
      try {
        prompt = await readFile(promptFile, "utf8");
      } catch (error) {
        throw new Error(`Could not read prompt file for batch review ${index + 1}: ${errorMessage(error)}`);
      }
      if (!prompt.trim()) throw new Error(`Prompt file for batch review ${index + 1} must not be empty`);
    }

    const provenance = validateReviewProvenance({
      repository: review.repository,
      commitSha: review.commit_sha || review.commitSha,
      reviewUrls: review.review_urls,
      prompt,
      requirePrompt: !existingConversationUrl,
    });

    return {
      effort: review.effort,
      model,
      prompt,
      promptFile,
      repository: provenance.repository,
      commitSha: provenance.commitSha,
      reviewUrls: provenance.reviewUrls,
      projectKey: provenance.projectKey,
      existingConversationUrl,
      reviewIndex: index,
    };
  }));
}

export function summarizeBatchResults(results, requestedCount = results.length) {
  const completedCount = results.filter((result) => result.status === "completed").length;
  const cleanupFailed = results.some((result) => result.cleanup_status === "failed");
  const skippedCount = results.filter((result) => result.status === "skipped").length;
  const transactionStartedCount = results.filter((result) => result.transaction_started === true).length;
  const submissionAttemptedCount = results.filter((result) => result.submission_attempted === true).length;
  const acknowledgedCount = results.filter((result) => result.submission === "acknowledged").length;
  return {
    status: completedCount === requestedCount && !cleanupFailed ? "completed" : "incomplete",
    review_count: requestedCount,
    requested_count: requestedCount,
    attempted_count: transactionStartedCount,
    transaction_started_count: transactionStartedCount,
    submission_attempted_count: submissionAttemptedCount,
    acknowledged_count: acknowledgedCount,
    completed_count: completedCount,
    failed_count: results.filter((result) => result.status !== "completed" && result.status !== "skipped").length,
    skipped_count: skippedCount,
    reviews: results,
  };
}

export function validateReviewBatch(reviews, { projectKey, repository } = {}) {
  if (!Array.isArray(reviews) || reviews.length === 0) {
    throw new Error("reviews must contain at least one review");
  }
  const expectedProjectKey = projectKey?.toLowerCase() || (repository ? deriveProjectKey(repository) : null);
  if (!expectedProjectKey) throw new Error("runReviewBatch requires an attached project key or repository");
  const expectedRepository = repository?.toLowerCase() || null;

  return reviews.map((review, index) => {
    if (!review || typeof review !== "object") throw new Error(`Review ${index + 1} must be an object`);
    const existingConversationUrl = resolveExistingConversationUrl(review, index);
    const model = normalizeModel(review.model);
    if (model !== undefined && model !== null && !SUPPORTED_MODELS.has(model)) {
      throw new Error(`Review ${index + 1} has unsupported model: ${review.model}`);
    }
    if (review.effort !== undefined && review.effort !== null && !SUPPORTED_EFFORTS.has(review.effort)) {
      throw new Error(`Review ${index + 1} has unsupported effort: ${review.effort}`);
    }
    if (!existingConversationUrl && !SUPPORTED_MODELS.has(model)) {
      throw new Error(`Review ${index + 1} must provide a supported model`);
    }
    if (!existingConversationUrl && !SUPPORTED_EFFORTS.has(review.effort)) {
      throw new Error(`Review ${index + 1} must provide a supported effort`);
    }
    const provenance = validateReviewProvenance({
      repository: review.repository,
      commitSha: review.commitSha || review.commit_sha,
      reviewUrls: review.reviewUrls || review.review_urls,
      prompt: review.prompt,
      requirePrompt: !existingConversationUrl,
    });
    if (expectedRepository && provenance.repository.toLowerCase() !== expectedRepository) {
      throw new Error(`Review ${index + 1} repository does not match the attached project: ${provenance.repository}`);
    }
    if (provenance.projectKey !== expectedProjectKey) {
      throw new Error(`Review ${index + 1} project key does not match the attached project: ${provenance.projectKey}`);
    }
    return {
      ...review,
      model,
      ...provenance,
      existingConversationUrl,
    };
  });
}

function profileLeasePath(userDataDir) {
  return `${canonicalProfilePath(userDataDir)}${PROFILE_LEASE_SUFFIX}`;
}

export async function acquireProfileLease(
  userDataDir,
  { writeMetadata = defaultWriteLeaseMetadata, isProcessAlive = defaultIsProcessAlive } = {},
) {
  const profilePath = canonicalProfilePath(userDataDir);
  const lockPath = profileLeasePath(profilePath);
  await mkdir(dirname(profilePath), { recursive: true });

  let handle;
  try {
    handle = await open(lockPath, "wx");
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    let metadata;
    try {
      metadata = JSON.parse(await readFile(lockPath, "utf8"));
    } catch (metadataError) {
      throw new Error(`ambiguous profile lease ownership: ${profilePath}`, { cause: metadataError });
    }
    if (!metadata || !Number.isInteger(metadata.pid) || typeof metadata.token !== "string" || metadata.profile !== profilePath) {
      throw new Error(`ambiguous profile lease ownership: ${profilePath}`);
    }
    const ownerAlive = await isProcessAlive(metadata.pid);
    if (ownerAlive) {
      throw new Error(`Browser profile is already in use: ${profilePath}`);
    }
    throw new Error(`Stale profile lease requires operator-confirmed recovery: ${profilePath}; lock path: ${lockPath}; after confirming PID ${metadata.pid} is dead, run Remove-Item -LiteralPath '${lockPath}'`);
  }

  const token = randomUUID();
  try {
    await writeMetadata(handle, { pid: process.pid, profile: profilePath, token, started_at: new Date().toISOString() });
    return { handle, lockPath, profilePath, token };
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(lockPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function defaultWriteLeaseMetadata(handle, metadata) {
  await handle.writeFile(`${JSON.stringify(metadata)}\n`, "utf8");
}

async function defaultIsProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

export async function releaseProfileLease(lease) {
  if (!lease) return;
  await lease.handle?.close().catch(() => {});
  if (!lease.token) return;
  let metadata;
  try {
    metadata = JSON.parse(await readFile(lease.lockPath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw new Error(`Profile lease ownership is ambiguous: ${lease.profilePath || lease.lockPath}`, { cause: error });
  }
  if (metadata?.token !== lease.token) return;
  await rm(lease.lockPath, { force: true });
}

export async function persistCleanupFailure(result, outputDir, cleanupReason) {
  result.cleanup_status = "failed";
  result.cleanup_warning = cleanupReason;
  result.failure_scope = result.failure_scope || "shared_context";
  if (!["completed", "blocked", "skipped"].includes(result.status)) {
    result.status = "incomplete";
  }
  result.failure_stage ||= "cleanup";
  result.failure_reason = appendFailureReason(result.failure_reason, `context cleanup failed: ${cleanupReason}`);
  if (outputDir) await writeResult(outputDir, result);
}

async function loadPlaywright() {
  try {
    const { chromium } = await import("playwright");
    return chromium;
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : "";
    throw new Error(`Playwright is required for the Node review runner${detail}`);
  }
}

export function resolveChromeExecutable({ platform = process.platform, env = process.env } = {}) {
  const explicitPath = env.CHROME_PATH || env.GOOGLE_CHROME_BIN;
  if (explicitPath) return explicitPath;

  const candidates = platform === "win32"
    ? [
        env.ProgramFiles && join(env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
        env["ProgramFiles(x86)"] && join(env["ProgramFiles(x86)"], "Google", "Chrome", "Application", "chrome.exe"),
        env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
      ]
    : platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          join(env.HOME || "", "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome"),
        ]
      : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];

  const existing = candidates.filter(Boolean).find((candidate) => existsSync(candidate));
  if (existing) return existing;
  if (platform === "linux") return candidates[0];
  throw new Error(`Chrome executable not found; set CHROME_PATH to the dedicated Chrome executable`);
}

export async function findAvailableTcpPort(preferredPort = DEFAULT_CDP_PORT, createServerFn = createServer) {
  const reserve = (port) => new Promise((resolvePort, reject) => {
    const server = createServerFn();
    const finish = (error, value) => {
      server.removeListener("error", onError);
      if (error) reject(error);
      else resolvePort(value);
    };
    const onError = (error) => finish(error);
    server.once("error", onError);
    server.listen({ host: "127.0.0.1", port }, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      server.close((error) => finish(error, actualPort));
    });
  });

  try {
    return await reserve(preferredPort);
  } catch (error) {
    if (error?.code !== "EADDRINUSE") throw error;
    return reserve(0);
  }
}

export async function waitForCdpEndpoint(
  endpoint,
  {
    fetchImpl = globalThis.fetch,
    timeoutMs = CDP_STARTUP_TIMEOUT_MS,
    pollIntervalMs = CDP_POLL_INTERVAL_MS,
  } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() <= deadline) {
    try {
      const response = await fetchImpl(`${endpoint}/json/version`);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollIntervalMs));
  }
  throw new Error(`Timed out waiting for Chrome CDP endpoint ${endpoint}: ${errorMessage(lastError)}`);
}

export async function waitForChromeCdpEndpoint(
  profilePath,
  {
    readFileImpl = readFile,
    waitForEndpoint = waitForCdpEndpoint,
    timeoutMs = CDP_STARTUP_TIMEOUT_MS,
    pollIntervalMs = CDP_POLL_INTERVAL_MS,
  } = {},
) {
  const activePortPath = join(profilePath, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  let lastError;
  let discoveredPort;
  let attemptedEndpoint;
  while (Date.now() <= deadline) {
    try {
      const [portLine] = (await readFileImpl(activePortPath, "utf8")).trim().split(/\r?\n/);
      const port = Number(portLine);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid Chrome DevTools port: ${portLine}`);
      discoveredPort = port;
      const endpoint = `http://127.0.0.1:${port}`;
      attemptedEndpoint = endpoint;
      await waitForEndpoint(endpoint, { timeoutMs, pollIntervalMs });
      return endpoint;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollIntervalMs));
  }
  throw new Error(
    `Timed out waiting for Chrome DevTools port file ${activePortPath}`
    + ` (profile ${profilePath}, port ${discoveredPort ?? "unknown"}, endpoint ${attemptedEndpoint ?? "unknown"}): ${errorMessage(lastError)}`,
  );
}

export async function waitForProcessExit(child, { timeoutMs = PROCESS_EXIT_TIMEOUT_MS } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (typeof child.once !== "function") throw new Error("Owned browser process does not expose an exit event");
  await new Promise((resolveExit, rejectExit) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      child.removeListener?.("exit", onExit);
      child.removeListener?.("close", onExit);
      child.removeListener?.("error", onError);
    };
    const onExit = () => { cleanup(); resolveExit(); };
    const onError = (error) => { cleanup(); rejectExit(error); };
    timer = setTimeout(() => {
      cleanup();
      rejectExit(new Error("Timed out waiting for owned browser process to exit"));
    }, timeoutMs);
    child.once("exit", onExit);
    child.once("close", onExit);
    child.once("error", onError);
  });
}

export async function launchDedicatedChrome(
  profilePath,
  {
    cdpPort = 0,
    executablePath,
    initialUrl,
    spawnProcess = spawn,
    waitForEndpoint = waitForCdpEndpoint,
  } = {},
) {
  await rm(join(profilePath, "DevToolsActivePort"), { force: true });
  const port = cdpPort;
  const executable = executablePath || resolveChromeExecutable();
  const chromeProcess = spawnProcess(
    executable,
    [
      `--user-data-dir=${profilePath}`,
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      "--no-first-run",
      "--no-default-browser-check",
      ...(initialUrl ? [initialUrl] : []),
    ],
    { detached: false, stdio: "ignore", windowsHide: true },
  );
  let spawnErrorListener;
  let spawnErrorPromise;
  try {
    if (typeof chromeProcess.once === "function") {
      spawnErrorPromise = new Promise((_, reject) => {
        spawnErrorListener = (error) => reject(error);
        chromeProcess.once("error", spawnErrorListener);
      });
    }
    const endpointWait = waitForChromeCdpEndpoint(profilePath, { waitForEndpoint });
    const endpoint = spawnErrorPromise ? await Promise.race([endpointWait, spawnErrorPromise]) : await endpointWait;
    const actualPort = Number(new URL(endpoint).port);
    return { endpoint, port: actualPort, process: chromeProcess };
  } catch (error) {
    error.chromeProcess = chromeProcess;
    try {
      chromeProcess.kill?.();
      await waitForProcessExit(chromeProcess);
      error.chromeProcessExited = true;
    } catch (cleanupError) {
      error.cleanupError = cleanupError;
    }
    throw error;
  } finally {
    if (spawnErrorListener) chromeProcess.removeListener?.("error", spawnErrorListener);
  }
}

async function connectToCdpContext(chromium, endpoint, options) {
  const browser = await chromium.connectOverCDP(endpoint);
  const contexts = browser.contexts();
  if (contexts.length > 1 && !options.contextIndexProvided) {
    await browser.close().catch(() => {});
    throw new Error(`Explicit --context-index is required when multiple authenticated browser contexts exist; available contexts: ${contexts.length}`);
  }
  const context = contexts[options.contextIndex];
  if (!context) {
    await browser.close().catch(() => {});
    throw new Error(`Authenticated browser context not found at index ${options.contextIndex}; available contexts: ${contexts.length}`);
  }
  return { browser, context };
}

export async function openContext(chromium, options, dependencies = {}) {
  if (options.cdpEndpoint) {
    const { browser, context } = await connectToCdpContext(chromium, options.cdpEndpoint, options);
    return { browser, context, ownsContext: false };
  }

  const derivedProjectKey = deriveProjectKey(options.repository);
  if (options.projectKey?.toLowerCase() !== derivedProjectKey) {
    throw new Error(`Project key does not match repository-derived key: expected ${derivedProjectKey}`);
  }
  const profilePath = validateProjectProfilePath(options.userDataDir, derivedProjectKey);
  await bindProfileIdentity(profilePath, options.repository, derivedProjectKey);
  const profileLease = await acquireProfileLease(profilePath);
  if (options.launchCdp) {
    let launched;
    try {
      const launch = dependencies.launchDedicatedChrome || launchDedicatedChrome;
      const chromeLaunchOptions = {
        cdpPort: options.cdpPortProvided ? options.cdpPort : 0,
        initialUrl: options.initialUrl,
      };
      launched = await launch(profilePath, chromeLaunchOptions);
      const { browser, context } = await connectToCdpContext(chromium, launched.endpoint, options);
      const reviewPage = await findBootstrapReviewPage(context, { preferredUrl: options.initialUrl });
      if (options.initialUrl && reviewPage.url() !== options.initialUrl) {
        await navigateToConversation(reviewPage, options.initialUrl);
      }
      return {
        browser,
        context,
        ownsContext: false,
        reviewPage,
        chromeProcess: launched.process,
        cdpEndpoint: launched.endpoint,
        profileLease,
        profilePath,
        projectKey: derivedProjectKey,
        repository: options.repository,
        chromeLaunchOptions,
        contextIndex: options.contextIndex,
        contextIndexProvided: options.contextIndexProvided,
      };
    } catch (error) {
      let processExited = error.chromeProcessExited === true;
      const ownedChromeProcess = launched?.process || error.chromeProcess;
      if (ownedChromeProcess) {
        try {
          ownedChromeProcess.kill?.();
          await waitForProcessExit(ownedChromeProcess);
          processExited = true;
        } catch (cleanupError) {
          error.cleanupError = cleanupError;
        }
      }
      if (processExited || !ownedChromeProcess) {
        try {
          await releaseProfileLease(profileLease);
        } catch (cleanupError) {
          error.cleanupError = cleanupError;
          error.message = `${errorMessage(error)}; profile lease cleanup failed: ${errorMessage(cleanupError)}`;
        }
      }
      throw error;
    }
  }
  let context;
  try {
    context = await chromium.launchPersistentContext(profilePath, {
      headless: false,
      executablePath: resolveChromeExecutable(),
    });
    const reviewPage = await findBootstrapReviewPage(context, { preferredUrl: options.initialUrl });
    if (options.initialUrl && reviewPage.url() !== options.initialUrl) {
      await navigateToConversation(reviewPage, options.initialUrl);
    }
    return {
      browser: null,
      context,
      ownsContext: true,
      reviewPage,
      profileLease,
      profilePath,
      projectKey: derivedProjectKey,
      repository: options.repository,
    };
  } catch (error) {
    let contextClosed = !context;
    if (context) {
      try {
        await context.close();
        contextClosed = true;
      } catch (cleanupError) {
        error.cleanupError = cleanupError;
        error.message = `${errorMessage(error)}; browser context cleanup failed: ${errorMessage(cleanupError)}`;
      }
    }
    if (contextClosed) {
      try {
        await releaseProfileLease(profileLease);
      } catch (cleanupError) {
        error.cleanupError = cleanupError;
        error.message = `${errorMessage(error)}; profile lease cleanup failed: ${errorMessage(cleanupError)}`;
      }
    }
    const detail = error instanceof Error ? `: ${error.message}` : "";
    throw new Error(`Could not launch the Playwright browser profile${detail}`);
  }
}

export async function findBootstrapReviewPage(context, { timeoutMs = 5000, pollIntervalMs = 50, preferredUrl = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const pages = context.pages();
    if (pages.length > 0) {
      const preferredPage = preferredUrl && pages.find((page) => {
        try {
          return page.url() === preferredUrl;
        } catch {
          return false;
        }
      });
      if (preferredPage) return preferredPage;
      const chatPage = pages.find((page) => {
        try {
          return page.url().startsWith("https://chatgpt.com/");
        } catch {
          return false;
        }
      });
      return chatPage || pages[0];
    }
    if (Date.now() >= deadline) throw new Error("ChatGPT bootstrap page was not available");
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollIntervalMs));
  }
}

async function waitForStartupComposer(page, timeoutMs = STARTUP_CHALLENGE_WAIT_MS) {
  const composer = page.getByRole("textbox", { name: "Ask ChatGPT" }).first();
  try {
    await composer.waitFor({ state: "visible", timeout: timeoutMs });
    return await composer.isVisible();
  } catch (error) {
    if (error?.name !== "TimeoutError") throw error;
    return false;
  }
}

function startupState(evidence) {
  if (evidence?.composerVisible) return "ready";
  if (evidence?.loginVisible) return "authentication";
  if (hasVisibleStartupChallenge(evidence)) return "challenge";
  return "unavailable";
}

function throwIfReviewInterrupted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Review startup interrupted before dispatch");
  error.code = "REVIEW_INTERRUPTED";
  error.failureScope = "shared_context";
  throw error;
}

function startupStateError(state, evidence) {
  const error = state === "challenge"
    ? new Error("ChatGPT challenge remained during bounded startup recovery")
    : state === "authentication"
      ? new Error("ChatGPT authentication is required for the dedicated profile")
      : new Error("ChatGPT startup did not expose a composer during bounded recovery");
  error.code = state === "challenge"
    ? "CHATGPT_CHALLENGE"
    : state === "authentication"
      ? "AUTHENTICATION_REQUIRED"
      : "COMPOSER_UNAVAILABLE";
  error.failureScope = "shared_context";
  error.visibleEvidence = evidence || null;
  return error;
}

async function restartOwnedProfile(attached, chromium, signal) {
  throwIfReviewInterrupted(signal);
  if (!attached?.profileLease || !attached.profilePath) {
    throw new Error("Startup challenge recovery requires an owned profile lease");
  }

  if (attached.ownsContext) {
    if (attached.context) await attached.context.close();
    attached.context = null;
    attached.reviewPage = null;
    attached.contextClosed = true;
    throwIfReviewInterrupted(signal);
    attached.context = await chromium.launchPersistentContext(attached.profilePath, {
      headless: false,
      executablePath: resolveChromeExecutable(),
    });
    attached.contextClosed = false;
    throwIfReviewInterrupted(signal);
    attached.reviewPage = await findBootstrapReviewPage(attached.context);
    throwIfReviewInterrupted(signal);
    return;
  }

  if (!attached.chromeProcess) {
    throw new Error("Startup challenge recovery cannot restart a browser process it does not own");
  }
  if (attached.browser) await attached.browser.close();
  attached.browser = null;
  throwIfReviewInterrupted(signal);
  if (!attached.chromeProcess.killed) attached.chromeProcess.kill?.();
  await waitForProcessExit(attached.chromeProcess);
  throwIfReviewInterrupted(signal);
  attached.chromeProcess = null;
  attached.context = null;
  attached.reviewPage = null;
  attached.contextClosed = true;

  let launched;
  try {
    launched = await launchDedicatedChrome(attached.profilePath, attached.chromeLaunchOptions || { cdpPort: 0 });
  } catch (error) {
    if (error?.chromeProcess && error.chromeProcessExited !== true) {
      attached.chromeProcess = error.chromeProcess;
    }
    if (signal?.aborted) {
      const interrupted = new Error("Review startup interrupted before dispatch", { cause: error });
      interrupted.code = "REVIEW_INTERRUPTED";
      interrupted.failureScope = "shared_context";
      throw interrupted;
    }
    throw error;
  }
  attached.chromeProcess = launched.process;
  attached.cdpEndpoint = launched.endpoint;
  throwIfReviewInterrupted(signal);
  const connected = await connectToCdpContext(chromium, launched.endpoint, {
    contextIndex: attached.contextIndex ?? DEFAULT_CONTEXT_INDEX,
    contextIndexProvided: attached.contextIndexProvided === true,
  });
  attached.browser = connected.browser;
  attached.context = connected.context;
  attached.contextClosed = false;
  throwIfReviewInterrupted(signal);
  attached.reviewPage = await findBootstrapReviewPage(attached.context);
  throwIfReviewInterrupted(signal);
}

async function preflightOwnedReviewContext(attached, chromium, signal) {
  throwIfReviewInterrupted(signal);
  try {
    await preflightAuthenticatedContext(attached.context, attached.reviewPage);
    throwIfReviewInterrupted(signal);
  } catch (error) {
    throwIfReviewInterrupted(signal);
    let evidence = error?.visibleEvidence || await captureVisibleEvidence(attached.reviewPage).catch(() => null);
    throwIfReviewInterrupted(signal);
    let state = startupState(evidence);
    if (state === "ready") {
      await preflightAuthenticatedContext(attached.context, attached.reviewPage);
      throwIfReviewInterrupted(signal);
      return;
    }
    if (state === "authentication") throw startupStateError(state, evidence);
    if (state === "unavailable"
      && ["CHATGPT_CHALLENGE", "AUTHENTICATION_REQUIRED"].includes(error?.code)) {
      throw startupStateError("unavailable", evidence);
    }
    if (state !== "challenge" || !attached.profileLease) {
      throw error;
    }

    if (await waitForStartupComposer(attached.reviewPage)) {
      throwIfReviewInterrupted(signal);
      await preflightAuthenticatedContext(attached.context, attached.reviewPage);
      throwIfReviewInterrupted(signal);
      return;
    }
    throwIfReviewInterrupted(signal);

    evidence = await captureVisibleEvidence(attached.reviewPage).catch(() => null);
    throwIfReviewInterrupted(signal);
    state = startupState(evidence);
    if (state === "ready") {
      await preflightAuthenticatedContext(attached.context, attached.reviewPage);
      throwIfReviewInterrupted(signal);
      return;
    }
    if (state === "authentication") throw startupStateError(state, evidence);
    if (state !== "challenge") throw startupStateError("unavailable", evidence);

    try {
      await restartOwnedProfile(attached, chromium, signal);
    } catch (restartError) {
      if (signal?.aborted && restartError?.code !== "REVIEW_INTERRUPTED") {
        const interrupted = new Error("Review startup interrupted before dispatch", { cause: restartError });
        interrupted.code = "REVIEW_INTERRUPTED";
        interrupted.failureScope = "shared_context";
        throw interrupted;
      }
      throw restartError;
    }
    try {
      await ensureChatGPTPage(attached.reviewPage);
      throwIfReviewInterrupted(signal);
    } catch (navigationError) {
      throwIfReviewInterrupted(signal);
      evidence = await captureVisibleEvidence(attached.reviewPage).catch(() => null);
      throwIfReviewInterrupted(signal);
      state = startupState(evidence);
      if (state === "ready" && attached.reviewPage.url().startsWith("https://chatgpt.com/")) {
        await preflightAuthenticatedContext(attached.context, attached.reviewPage);
        throwIfReviewInterrupted(signal);
        return;
      }
      if (state === "challenge" || state === "authentication") {
        const stateError = startupStateError(state, evidence);
        stateError.cause = navigationError;
        throw stateError;
      }
      if (navigationError?.name === "TimeoutError") {
        const unavailable = startupStateError("unavailable", evidence);
        unavailable.cause = navigationError;
        throw unavailable;
      }
      navigationError.visibleEvidence = evidence;
      navigationError.failureScope = "shared_context";
      throw navigationError;
    }
    if (await waitForStartupComposer(attached.reviewPage)) {
      throwIfReviewInterrupted(signal);
      await preflightAuthenticatedContext(attached.context, attached.reviewPage);
      throwIfReviewInterrupted(signal);
      return;
    }
    throwIfReviewInterrupted(signal);

    evidence = await captureVisibleEvidence(attached.reviewPage).catch(() => null);
    throwIfReviewInterrupted(signal);
    state = startupState(evidence);
    if (state === "ready") {
      await preflightAuthenticatedContext(attached.context, attached.reviewPage);
      throwIfReviewInterrupted(signal);
      return;
    }
    throw startupStateError(state, evidence);
  }
}

export async function openReviewContext(options, { onContextOpened, signal } = {}) {
  const chromium = await loadPlaywright();
  const attached = await openContext(chromium, options);
  let removeStartupCleanup = () => {};
  try {
    removeStartupCleanup = onContextOpened?.(attached) || removeStartupCleanup;
    throwIfReviewInterrupted(signal);
    if (!options.skipPreflight) {
      if (options.captureOnly || options.existingConversationUrl) {
        await preflightCaptureContext(attached.context, attached.reviewPage);
      } else {
        await preflightOwnedReviewContext(attached, chromium, signal);
      }
    }
    throwIfReviewInterrupted(signal);
    return attached;
  } catch (error) {
    try {
      if (removeStartupCleanup.closeOnce) await removeStartupCleanup.closeOnce();
      else await closeContext(attached);
      error.cleanupAttempted = true;
    } catch (cleanupError) {
      error.cleanupAttempted = true;
      error.cleanupError = cleanupError;
      error.message = `${errorMessage(error)}; setup cleanup failed: ${errorMessage(cleanupError)}`;
    }
    removeStartupCleanup();
    throw error;
  }
}

export async function closeContext(attached) {
  if (attached?.closed) return;
  if (!attached) return;
  const { browser, context, ownsContext, page, profileLease, chromeProcess } = attached;
  let cleanupError;
  let ownedContextClosed = !ownsContext || attached.contextClosed === true;
  let chromeProcessExited = !chromeProcess;
  try {
    if (ownsContext && context) {
      await context.close();
      ownedContextClosed = true;
    }
  } catch (error) {
    cleanupError = error;
  }
  if (!ownsContext) {
    try {
      if (page) await page.close();
    } catch (error) {
      cleanupError ||= error;
    }
    try {
      if (browser) await browser.close();
    } catch (error) {
      cleanupError ||= error;
    }
    try {
      if (chromeProcess && !chromeProcess.killed) chromeProcess.kill?.();
      if (chromeProcess) {
        await waitForProcessExit(chromeProcess);
        chromeProcessExited = true;
      }
    } catch (error) {
      cleanupError ||= error;
    }
  }
  if (ownedContextClosed && profileLease && chromeProcessExited) {
    try {
      await releaseProfileLease(profileLease);
    } catch (error) {
      cleanupError ||= error;
    }
  }
  if (cleanupError) throw cleanupError;
  attached.closed = true;
}

export function installTerminationCleanup(attached, closeAttachedContext = closeContext, onSignal = null) {
  if (!attached) return () => {};

  const handlers = new Map();
  let cleanupPromise;
  let signalCode = null;
  const closeOnce = () => {
    cleanupPromise ||= Promise.resolve().then(() => closeAttachedContext(attached));
    return cleanupPromise;
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    const handler = () => {
      signalCode = signal === "SIGINT" ? 130 : 143;
      if (onSignal) {
        try {
          onSignal(signalCode);
        } catch {
          closeOnce().catch(() => {});
        }
      } else {
        closeOnce().catch(() => {});
      }
    };
    handlers.set(signal, handler);
    process.once(signal, handler);
  }

  const remove = () => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
  };
  remove.closeOnce = closeOnce;
  remove.getSignalCode = () => signalCode;
  return remove;
}

async function isContextHealthy(context) {
  if (!context || typeof context.pages !== "function") return true;
  try {
    await context.pages();
    return true;
  } catch {
    return false;
  }
}

async function classifyFailureScope(stage, error, context) {
  if (!(await isContextHealthy(context))) return "shared_context";
  if (error?.failureScope) return error.failureScope;
  if (/(?:browser|context|target|page).*(?:closed|close|disconnect)|(?:closed|close|disconnect).*(?:browser|context|target|page)/i.test(errorMessage(error))) {
    return "shared_context";
  }
  if (stage === "selection" || stage === "readiness") return "review";
  if (stage === "submission" || stage === "completion") return "review";
  return null;
}

function appendFailureReason(currentReason, suffix) {
  if (!currentReason) return suffix;
  if (currentReason.includes(suffix)) return currentReason;
  return `${currentReason}; ${suffix}`;
}

function recordVisibleConversation(result, snapshot) {
  const conversationId = snapshot?.conversationId || extractConversationIdentity(snapshot?.currentUrl || "");
  if (!conversationId || !snapshot?.currentUrl) return;
  result.last_visible_conversation_url = snapshot.currentUrl;
  result.last_visible_conversation_id = conversationId;
}

function isPageClosed(page) {
  try {
    return typeof page?.isClosed === "function" && page.isClosed();
  } catch {
    return true;
  }
}

export function markCleanupFailure(result, cleanupReason) {
  result.cleanup_status = "failed";
  result.cleanup_warning = cleanupReason;
  result.failure_scope = "shared_context";
  if (!["completed", "blocked", "skipped"].includes(result.status)) {
    result.status = "incomplete";
  }
  result.failure_stage ||= "cleanup";
  result.failure_reason = appendFailureReason(result.failure_reason, `cleanup failed: ${cleanupReason}`);
}

export async function runReviewTransaction(context, options) {
  options = { captureMode: true, ...(options || {}) };
  const hasExistingConversationUrl = Object.prototype.hasOwnProperty.call(options || {}, "existingConversationUrl")
    && options.existingConversationUrl !== undefined;
  options = hasExistingConversationUrl
    ? { ...options, existingConversationUrl: normalizeExistingConversationUrl(options.existingConversationUrl) }
    : options;
  const dependencies = options.dependencies || {};
  const runPrompt = dependencies.runReviewPromptInNewTab || runReviewPromptInNewTab;
  const waitForCompletion = dependencies.waitForReviewCompletion || waitForReviewCompletion;
  const persistResult = dependencies.writeResult || writeResult;
  const writeResponse = dependencies.writeResponse || ((filePath, content) => atomicWrite(filePath, content));
  const closePage = dependencies.closePage || ((reviewPage) => reviewPage.close());
  let result = createResult(options);
  let outputDir;
  let runId;
  let page;
  let reviewBaseline;
  let dispatchState = "not_dispatched";
  let stage = "artifacts";
  let resultPersisted = false;
  let checkpointResponse = null;
  let checkpointSnapshot = null;
  let lastAcceptedSnapshot = null;
  let lastPersistedResponse = null;
  let completionDeadlineAt = null;
  let recoveredCompletionSettled = false;
  const existingConversationCapture = Boolean(options.existingConversationUrl);
  const captureMode = options.captureMode === true || existingConversationCapture;

  const persist = async () => {
    if (!outputDir) throw new Error("Review output directory was not allocated");
    await persistResult(outputDir, result);
    resultPersisted = true;
  };

  const sameResponseIdentity = (left, right) => Boolean(
    left?.conversationId
      && right?.conversationId
      && left?.assistantMessageId
      && right?.assistantMessageId
      && left.conversationId === right.conversationId
      && left.assistantMessageId === right.assistantMessageId,
  );

  const persistResponse = async (response, { authoritative = false, snapshot = null } = {}) => {
    const responseText = typeof response === "string" ? response.trim() : "";
    if (!outputDir) return;
    const preserveCheckpoint = !authoritative
      && checkpointResponse
      && sameResponseIdentity(checkpointSnapshot, snapshot)
      && responseText.length < checkpointResponse.length;
    const acceptedResponse = preserveCheckpoint ? checkpointResponse : responseText;
    const acceptedSnapshot = preserveCheckpoint ? checkpointSnapshot : snapshot;
    const responsePath = join(outputDir, authoritative ? "response.md" : "response.partial.md");
    const responseConversationId = acceptedSnapshot?.conversationId || null;
    const duplicateResponse = responseConversationId
      && lastPersistedResponse?.path === responsePath
      && lastPersistedResponse.conversationId === responseConversationId
      && lastPersistedResponse.text === acceptedResponse;
    if (!duplicateResponse) {
      await writeResponse(responsePath, acceptedResponse ? `${acceptedResponse}\n` : "");
      lastPersistedResponse = responseConversationId
        ? { path: responsePath, conversationId: responseConversationId, text: acceptedResponse }
        : null;
    }
    if (authoritative) {
      result.response_path = "response.md";
      result.partial_response_path = null;
    } else {
      result.partial_response_path = "response.partial.md";
    }
    checkpointResponse = acceptedResponse;
    checkpointSnapshot = acceptedSnapshot || checkpointSnapshot;
    result.response_capture = authoritative ? "final" : "partial";
    if (captureMode && authoritative && acceptedResponse) {
      result.capture_status = "captured";
      result.no_assistant_output_visible = false;
    }
    if (authoritative) {
      try {
        await rm(join(outputDir, "response.partial.md"), { force: true });
      } catch (error) {
        result.response_cleanup_warning = errorMessage(error);
      }
    }
    return acceptedSnapshot;
  };

  const persistNoAssistantOutput = async () => {
    if (!outputDir || result.response_path) return;
    const previousStage = stage;
    stage = "artifacts";
    try {
      await writeResponse(join(outputDir, "response.md"), "no assistant output\n");
    } catch (error) {
      throw error;
    }
    stage = previousStage;
    result.response_path = "response.md";
    result.capture_status = "incomplete";
    result.no_assistant_output_visible = true;
  };

  const persistCaptureUnavailable = async () => {
    if (result.response_path) {
      result.no_assistant_output_visible = false;
      return;
    }
    result.no_assistant_output_visible = null;
    if (!outputDir) return;
    const previousStage = stage;
    stage = "artifacts";
    try {
      await writeResponse(
        join(outputDir, "response.md"),
        "no assistant text could be extracted from the expected conversation at capture time\n",
      );
      result.response_path = "response.md";
      result.response_capture = "none";
      result.capture_status = "incomplete";
    } finally {
      stage = previousStage;
    }
  };

  const persistCaptureFailure = async () => {
    if (result.response_path) return;
    result.capture_status = "incomplete";
    if (result.no_assistant_output_visible === true) {
      await persistNoAssistantOutput();
    } else {
      await persistCaptureUnavailable();
    }
  };

  const persistSnapshot = async (snapshot) => {
    if (!snapshot) return;
    recordVisibleConversation(result, snapshot);
    if (snapshot.conversationMatches === true && snapshot.assistantTextObserved === true) {
      result.no_assistant_output_visible = !snapshot.assistantText?.trim();
    }
    if (snapshot.checkpointAccepted === false) {
      await persist().catch((error) => {
        result.failure_reason = appendFailureReason(result.failure_reason, `result checkpoint failed: ${errorMessage(error)}`);
      });
      return;
    }
    if (snapshot.checkpointAccepted !== true && result.conversation_id && snapshot.conversationId && snapshot.conversationId !== result.conversation_id) {
      await persist().catch((error) => {
        result.failure_reason = appendFailureReason(result.failure_reason, `result checkpoint failed: ${errorMessage(error)}`);
      });
      return;
    }
    if (snapshot.currentUrl) result.conversation_url = snapshot.currentUrl;
    if (snapshot.conversationId) result.conversation_id = snapshot.conversationId;
    const responseTurnObserved = snapshot.responseTurnObserved !== false;
    const responseText = snapshot.assistantText?.trim();
    if (snapshot.checkpointAccepted !== false
      && (responseTurnObserved || existingConversationCapture)
      && (captureMode ? Boolean(responseText) : (snapshot.assistantMessageId || responseText))) {
      try {
        const acceptedSnapshot = await persistResponse(responseText, { authoritative: captureMode, snapshot });
        lastAcceptedSnapshot = acceptedSnapshot || snapshot;
      } catch (error) {
        result.failure_reason = appendFailureReason(result.failure_reason, `response checkpoint failed: ${errorMessage(error)}`);
        return;
      }
    } else {
      lastAcceptedSnapshot = snapshot;
    }
    if (snapshot.responseTurnObserved !== false && snapshot.assistantMessageId) result.assistant_message_id = snapshot.assistantMessageId;
    if (snapshot.responseTurnObserved !== false && snapshot.assistantTurnCount !== undefined && snapshot.assistantTurnCount !== null) {
      result.assistant_turn_index = Math.max(0, snapshot.assistantTurnCount - 1);
    }
    await persist().catch((error) => {
      result.failure_reason = appendFailureReason(result.failure_reason, `result checkpoint failed: ${errorMessage(error)}`);
    });
  };

  try {
    if (options.runOutputDir) {
      outputDir = resolve(options.runOutputDir);
      runId = options.runId || basename(outputDir);
    } else {
      ({ outputDir, runId } = await createRunOutputDirectory(options.outputDir));
    }
    result = createResult({ ...options, runId });
    result.transaction_started = true;
    await persist();

    stage = options.existingConversationUrl ? "completion" : "selection";
    const runPromptOptions = {
      effort: options.effort,
      model: options.model,
      prompt: options.prompt,
    };
    if (options.reviewPage) runPromptOptions.reviewPage = options.reviewPage;
    if (options.existingConversationUrl) {
      runPromptOptions.existingConversationUrl = options.existingConversationUrl;
      runPromptOptions.onSnapshot = persistSnapshot;
      if (captureMode) {
        runPromptOptions.captureIntervalMs = options.reopenIntervalMs;
        runPromptOptions.reopenPage = options.reopenPage;
        runPromptOptions.captureLock = options.captureLock;
      }
    } else {
      runPromptOptions.dispatchGate = options.dispatchGate;
      runPromptOptions.afterDispatchAttempt = async () => {
        await options.dispatchGate?.afterDispatchAttempt?.();
      };
      runPromptOptions.onModelVerified = async ({ model, effort }) => {
        result.model_verified = model;
        result.effort_verified = effort;
        stage = "prompt_entry";
        try {
          await persist();
        } catch (error) {
          stage = "artifacts";
          throw error;
        }
      };
      runPromptOptions.beforeSubmit = async () => {
        stage = "submission";
        result.submission_attempted = true;
        result.submission = "attempted";
        result.dispatch_state = "possibly_dispatched";
        try {
          await persist();
        } catch (error) {
          stage = "artifacts";
          throw error;
        }
      };
    }
    runPromptOptions.signal = options.abortSignal;
    const review = await runPrompt(context, runPromptOptions);
    page = review.page;
    reviewBaseline = review;
    if (!options.existingConversationUrl && review.promptSubmitted !== true) {
      stage = "submission";
      throw new Error("Review prompt submission was not confirmed by the helper");
    }
    if (options.existingConversationUrl && review.readOnlyVerification !== true) {
      stage = "completion";
      throw new Error("Existing conversation verification was not confirmed by the helper");
    }
    result.model_verified = review.modelVerified ?? (options.existingConversationUrl ? null : review.model);
    result.effort_verified = review.effortVerified ?? (options.existingConversationUrl ? null : review.effort);
    result.submission = options.existingConversationUrl ? "not_attempted" : review.submission;
    dispatchState = review.dispatchState || (options.existingConversationUrl ? "not_dispatched" : "acknowledged");
    result.dispatch_state = dispatchState;
    if (review.checkpointAccepted !== false) {
      result.conversation_url = review.currentUrl || result.conversation_url;
      result.conversation_id = review.conversationId || result.conversation_id;
    }
    recordVisibleConversation(result, review);
    result.completion = "waiting";
    stage = "artifacts";
    await persist();

    stage = "completion";
    completionDeadlineAt ||= Date.now() + COMPLETION_TIMEOUT_MS;
    const completion = review.completion || (captureMode
      ? await captureReviewResponse(page, {
        intervalMs: options.reopenIntervalMs,
        captureDueAt: review.dispatchAt ? review.dispatchAt + options.reopenIntervalMs : null,
        freshConversation: !existingConversationCapture,
        conversationUrl: options.existingConversationUrl || result.last_visible_conversation_url || review.currentUrl || result.conversation_url || page.url(),
        submittedPrompt: existingConversationCapture ? review.submittedPrompt : null,
        submittedUserTurnId: existingConversationCapture ? review.submittedUserTurnId : null,
        reopenPage: options.reopenPage,
        captureLock: options.captureLock,
        onSnapshot: persistSnapshot,
        signal: options.abortSignal,
      })
      : await waitForCompletion(page, {
        baseline: review,
        deadlineAt: completionDeadlineAt,
        onSnapshot: persistSnapshot,
        acceptSnapshot: (snapshot) => isResponseContentReady(snapshot.assistantText),
        signal: options.abortSignal,
      }));
    page = completion.page || page;
    const rejectedCompletion = completion.checkpointAccepted === false
      || (lastAcceptedSnapshot && completion.conversationId && completion.conversationId !== lastAcceptedSnapshot.conversationId);
    const completionSnapshot = rejectedCompletion
      ? lastAcceptedSnapshot
        ? { ...completion, ...lastAcceptedSnapshot, response: lastAcceptedSnapshot.assistantText || null }
        : null
      : completion;
    result.completion = completion.status;
    result.content_evidence_unconfirmed = completion.contentEvidenceUnconfirmed === true;
    if (completionSnapshot) {
      result.conversation_url = completionSnapshot.currentUrl || result.conversation_url || null;
      result.conversation_id = completionSnapshot.conversationId || result.conversation_id || null;
      if (completionSnapshot.responseTurnObserved !== false) {
        result.assistant_message_id = completionSnapshot.assistantMessageId || result.assistant_message_id || null;
        result.assistant_turn_index = completionSnapshot.assistantTurnIndex ?? result.assistant_turn_index ?? null;
      }
    }

    const visibleAssistantCaptured = completionSnapshot?.checkpointAccepted !== false
      && (existingConversationCapture
        ? Boolean(completionSnapshot?.response?.trim())
        : completionSnapshot?.responseTurnObserved !== false
          && (Boolean(completionSnapshot?.assistantMessageId) || Boolean(completionSnapshot?.response?.trim())));
    const responseStructurallyFinal = completion.status === "confirmed"
      && completionSnapshot?.responseTurnObserved !== false
      && Boolean(completionSnapshot?.response?.trim());
    const responseContentReady = responseStructurallyFinal
      && isResponseContentReady(completionSnapshot?.response);
    if (visibleAssistantCaptured
      && (existingConversationCapture || completionSnapshot.responseTurnObserved !== false)) {
      stage = "artifacts";
      await persistResponse(completionSnapshot.response, {
        authoritative: captureMode || responseStructurallyFinal,
        snapshot: completionSnapshot,
      });
    }
    if (captureMode && !visibleAssistantCaptured) {
      result.capture_status = "incomplete";
      const inspectedExpectedConversation = completion.assistantTextObserved === true
        && completion.conversationMatches === true;
      const inspectedAssistantText = typeof completion.assistantText === "string"
        ? completion.assistantText
        : typeof completion.response === "string" ? completion.response : "";
      if (inspectedExpectedConversation && !inspectedAssistantText.trim()) {
        await persistNoAssistantOutput();
        result.failure_reason = appendFailureReason(result.failure_reason, "No visible assistant output was captured");
      } else if (inspectedExpectedConversation) {
        result.no_assistant_output_visible = false;
        result.failure_reason = appendFailureReason(result.failure_reason, "Visible assistant output could not be associated with the submitted turn");
      } else {
        await persistCaptureUnavailable();
        result.failure_reason = appendFailureReason(result.failure_reason, "The expected conversation could not be inspected for assistant output");
      }
      result.status = "incomplete";
      result.failure_scope = "review";
      result.failure_stage = "completion";
      result.failure_reason = appendFailureReason(result.failure_reason, completion.failureReason);
    } else if (captureMode) {
      result.capture_status = "captured";
      result.no_assistant_output_visible = false;
      if (!existingConversationCapture) {
        result.submission = "acknowledged";
        result.dispatch_state = "acknowledged";
        dispatchState = "acknowledged";
      }
      result.status = "completed";
      result.failure_scope = null;
      result.failure_stage = null;
      result.failure_reason = null;
    } else if (completion.status !== "confirmed") {
      result.status = "incomplete";
      result.failure_scope = "review";
      result.failure_stage = "completion";
      result.failure_reason = appendFailureReason(result.failure_reason, completion.failureReason || "Review completion was not confirmed");
    } else if (!responseStructurallyFinal) {
      result.status = "incomplete";
      result.failure_scope = "review";
      result.failure_stage = "completion";
      result.failure_reason = appendFailureReason(result.failure_reason, "Review lifecycle settled before a final response was observed");
    } else if (!responseContentReady || !hasRevisionEvidence(completionSnapshot?.response, options)) {
      result.content_evidence_unconfirmed = true;
      result.status = "incomplete";
      result.failure_scope = "review";
      result.failure_stage = "completion";
      result.failure_reason = appendFailureReason(
        result.failure_reason,
        !responseContentReady
          ? "Review response completed without a conclusive review outcome"
          : "Review response completed without citing the requested revision or file marker",
      );
    } else {
      if (!options.existingConversationUrl) {
        result.submission = "acknowledged";
        result.dispatch_state = "acknowledged";
      }
      result.status = "completed";
      result.failure_scope = null;
      result.failure_stage = null;
      result.failure_reason = null;
    }
  } catch (error) {
    const transactionFailureReason = errorMessage(error);
    if (error?.reviewPage) {
      page = error.reviewPage;
      reviewBaseline = error.reviewBaseline;
    }
    if (error?.code === "MODEL_SELECTOR_NOT_READY") stage = "readiness";
    if (error?.code === "COMPOSER_EMPTY" || error?.code === "SEND_NOT_READY") stage = "prompt_entry";
    dispatchState = error.dispatchState
      || (error.submissionAttempted || (stage === "submission" && result.submission_attempted) ? "possibly_dispatched" : dispatchState);
    result.dispatch_state = dispatchState;
    result.submission_attempted = dispatchState !== "not_dispatched";
    if (dispatchState === "not_dispatched") result.submission = "not_started";
    else if (result.submission !== "acknowledged") result.submission = "ambiguous";
    if (dispatchState === "not_dispatched") {
      await options.dispatchGate?.settled?.();
    } else if (stage === "submission") {
      result.failure_scope = isPageClosed(page)
        ? "shared_context"
        : await classifyFailureScope(stage, error, context);
      if (result.failure_scope === "shared_context") options.dispatchGate?.stop?.();
      await options.dispatchGate?.afterDispatchAttempt?.();
    }
    result.failure_code = error?.code || result.failure_code || null;
    if (error?.promptDiagnostic) result.prompt_entry_diagnostic = error.promptDiagnostic;
    if (error.visibleEvidence) result.visible_evidence = error.visibleEvidence;
    if (error?.interruptionSnapshot) {
      const interruptionSnapshot = error.interruptionSnapshot;
      const interruptionConversationId = extractConversationIdentity(interruptionSnapshot.currentUrl || "");
      if (interruptionConversationId && interruptionSnapshot.checkpointAccepted !== false) {
        result.conversation_url = interruptionSnapshot.currentUrl;
        result.conversation_id = interruptionConversationId;
      }
      await persistSnapshot(interruptionSnapshot);
    }
    if (captureMode && stage === "completion") {
      await persistCaptureFailure().catch((capturePersistenceError) => {
        result.failure_reason = appendFailureReason(
          result.failure_reason,
          `capture outcome persistence failed: ${errorMessage(capturePersistenceError)}`,
        );
      });
    }
    const pageOpen = page && !isPageClosed(page);
    if (pageOpen) {
      const baseline = error.reviewBaseline || reviewBaseline;
      let currentUrl = null;
      try {
        currentUrl = typeof page.url === "function" ? page.url() : null;
      } catch {
        currentUrl = null;
      }
      const currentConversationId = extractConversationIdentity(currentUrl || "");
      recordVisibleConversation(result, { currentUrl, conversationId: currentConversationId });
      if (!options.existingConversationUrl) {
        result.conversation_url ||= baseline?.conversationUrl || null;
        result.conversation_id ||= baseline?.conversationId || null;
      }
      const captureConversationUrl = result.last_visible_conversation_url || currentUrl;
      if (captureMode
        && stage === "submission"
        && dispatchState !== "not_dispatched"
        && baseline) {
        try {
          stage = "completion";
          result.completion = "waiting";
          await persist();
          const capture = await captureReviewResponse(page, {
            intervalMs: options.reopenIntervalMs,
            captureDueAt: baseline.dispatchAt ? baseline.dispatchAt + options.reopenIntervalMs : null,
            freshConversation: true,
            conversationUrl: captureConversationUrl,
            reopenPage: options.reopenPage,
            captureLock: options.captureLock,
            onSnapshot: persistSnapshot,
            signal: options.abortSignal,
          });
          page = capture.page || page;
          if (capture.checkpointAccepted && capture.response?.trim()) {
            stage = "artifacts";
            await persistResponse(capture.response, { authoritative: true, snapshot: capture });
            stage = "completion";
            result.completion = "captured";
            result.capture_status = "captured";
            result.submission = "acknowledged";
            result.dispatch_state = "acknowledged";
            dispatchState = "acknowledged";
            result.status = "completed";
            result.failure_scope = null;
            result.failure_stage = null;
            result.failure_reason = null;
            recoveredCompletionSettled = true;
          } else {
            result.completion = "incomplete";
            result.capture_status = "incomplete";
            if (capture.assistantTextObserved === true
              && capture.conversationMatches === true
              && !capture.assistantText?.trim()) {
              await persistNoAssistantOutput();
            } else if (capture.assistantTextObserved !== true || capture.conversationMatches !== true) {
              await persistCaptureUnavailable();
            } else {
              result.no_assistant_output_visible = false;
            }
            result.failure_scope = "review";
            result.failure_stage = "completion";
            result.failure_reason = appendFailureReason(
              result.failure_reason || transactionFailureReason,
              capture.failureReason || "No visible assistant output was captured after ambiguous dispatch",
            );
          }
        } catch (captureError) {
          result.completion = "incomplete";
          result.capture_status = "incomplete";
          await persistCaptureUnavailable().catch(() => {});
          result.failure_reason = appendFailureReason(
            result.failure_reason || transactionFailureReason,
            `ambiguous-dispatch capture failed: ${errorMessage(captureError)}`,
          );
        }
      }
      if (!captureMode
        && error.code !== "REVIEW_INTERRUPTED"
        && dispatchState !== "not_dispatched"
        && baseline
        && result.completion !== "confirmed") {
        try {
          completionDeadlineAt ||= Date.now() + COMPLETION_TIMEOUT_MS;
          const timeoutMs = dispatchState === "possibly_dispatched" && result.submission !== "acknowledged"
            ? AMBIGUOUS_DISPATCH_TIMEOUT_MS
            : undefined;
          const completion = await waitForCompletion(page, {
            baseline,
            deadlineAt: completionDeadlineAt,
            timeoutMs,
            initialTimeoutMs: timeoutMs,
            completionTimeoutMs: COMPLETION_TIMEOUT_MS,
            onSnapshot: persistSnapshot,
            acceptSnapshot: (snapshot) => isResponseContentReady(snapshot.assistantText),
            signal: options.abortSignal,
          });
          result.completion = completion.status;
           result.content_evidence_unconfirmed = completion.contentEvidenceUnconfirmed === true;
           const rejectedCompletion = completion.checkpointAccepted === false
             || (lastAcceptedSnapshot && completion.conversationId && completion.conversationId !== lastAcceptedSnapshot.conversationId);
            const completionSnapshot = rejectedCompletion
              ? lastAcceptedSnapshot
                ? { ...completion, ...lastAcceptedSnapshot, response: lastAcceptedSnapshot.assistantText || null }
                : null
              : completion;
            if (completionSnapshot) {
              result.conversation_url = completionSnapshot.currentUrl || result.conversation_url;
              result.conversation_id = completionSnapshot.conversationId || result.conversation_id;
              if (completionSnapshot.responseTurnObserved !== false) {
                result.assistant_message_id = completionSnapshot.assistantMessageId || null;
                result.assistant_turn_index = completionSnapshot.assistantTurnIndex ?? null;
              }
            }
            const responseStructurallyFinal = completion.status === "confirmed"
              && Boolean(completionSnapshot?.response?.trim());
            const responseContentReady = responseStructurallyFinal
              && isResponseContentReady(completionSnapshot?.response);
            if (completionSnapshot?.checkpointAccepted !== false
              && (existingConversationCapture || completionSnapshot.responseTurnObserved !== false)
              && completionSnapshot?.response
              && outputDir) {
              await persistResponse(completionSnapshot.response, { authoritative: captureMode || responseStructurallyFinal, snapshot: completionSnapshot });
            }
            if (completion.status === "confirmed") {
              if (!options.existingConversationUrl) {
                result.submission = "acknowledged";
                result.dispatch_state = "acknowledged";
              }
              recoveredCompletionSettled = true;
              if (!responseStructurallyFinal) {
                result.status = "incomplete";
                result.failure_scope = "review";
                result.failure_stage = "completion";
                result.failure_reason = "Review lifecycle settled before a final response was observed";
              } else if (responseContentReady && hasRevisionEvidence(completionSnapshot?.response, options)) {
                result.status = "completed";
                result.failure_scope = null;
                result.failure_stage = null;
                result.failure_reason = null;
              } else {
                result.content_evidence_unconfirmed = true;
                result.status = "incomplete";
                result.failure_scope = "review";
                result.failure_stage = "completion";
                result.failure_reason = !responseContentReady
                  ? "Review response completed without a conclusive review outcome"
                  : "Review response completed without citing the requested revision or file marker";
              }
            }
          } catch (preservationError) {
          result.failure_reason = appendFailureReason(
            result.failure_reason || transactionFailureReason,
            `evidence preservation failed: ${errorMessage(preservationError)}`,
          );
        }
      }
    }
    if (pageOpen && !result.visible_evidence) {
      result.visible_evidence = await captureVisibleEvidence(page).catch(() => null);
    }
    if (result.completion === "waiting") {
      result.completion = "incomplete";
      result.failure_reason = appendFailureReason(
        result.failure_reason,
        captureMode
          ? `Response capture failed: ${transactionFailureReason}`
          : "Review completion could not be confirmed after recovery",
      );
    }
    if (result.status !== "completed") {
      result.status = ["artifacts", "readiness", "selection", "prompt_entry"].includes(stage) ? "blocked" : "incomplete";
    }
    if (result.status !== "completed" && !recoveredCompletionSettled) {
      result.failure_scope = options.reviewPage && isPageClosed(page)
        ? "shared_context"
        : await classifyFailureScope(stage, error, context);
      result.failure_stage = stage;
      result.failure_reason ||= transactionFailureReason;
      if (stage === "submission" && result.submission !== "acknowledged" && dispatchState !== "not_dispatched") {
        result.submission = "ambiguous";
      }
    }
    if (result.failure_scope === "shared_context") {
      options.dispatchGate?.stop?.();
    }
  } finally {
    if (outputDir) {
      try {
        stage = "artifacts";
        result.cleanup_status = page ? "pending" : "not_needed";
        await persistResult(outputDir, { ...result, status: "running" });
        resultPersisted = true;
      } catch (error) {
        const artifactReason = errorMessage(error);
        if (result.failure_stage !== "artifacts") {
          result.status = "blocked";
          result.failure_stage = "artifacts";
        }
        result.failure_reason = appendFailureReason(result.failure_reason, `result write failed: ${artifactReason}`);
      }
    }

    try {
      if (page) {
        if (!existingConversationCapture || !options.reviewPage) await closePage(page);
        result.cleanup_status = "completed";
        if (["confirmed", "captured"].includes(result.completion) && !result.failure_stage) result.status = "completed";
      }
    } catch (error) {
      markCleanupFailure(result, errorMessage(error));
    }

    if (outputDir && resultPersisted && (["completed", "not_needed"].includes(result.cleanup_status) || result.cleanup_warning)) {
      try {
        await persistResult(outputDir, result);
      } catch (error) {
        const artifactReason = errorMessage(error);
        result.cleanup_warning = result.cleanup_warning
          ? `${result.cleanup_warning}; result update failed: ${artifactReason}`
          : `result update failed: ${artifactReason}`;
        result.status = "incomplete";
        result.failure_stage = "artifacts";
        result.failure_reason = appendFailureReason(result.failure_reason, `final result persistence failed: ${artifactReason}`);
      }
    }
  }

  return {
    ...result,
    output_dir: outputDir ? relative(process.cwd(), outputDir) : null,
  };
}

function createCaptureLock() {
  let tail = Promise.resolve();
  return async (operation) => {
    const previous = tail;
    let release;
    tail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  };
}

function createParallelDispatchGate(staggerMs = 3000) {
  let dispatchTail = Promise.resolve();
  let previousDispatchAt = null;
  let stoppedReason = null;

  return {
    for(index) {
      const previousSlot = dispatchTail;
      let releaseSlot;
      dispatchTail = new Promise((resolve) => { releaseSlot = resolve; });
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        releaseSlot();
      };
      return {
        beforePreparation: async () => {
          await previousSlot;
          if (stoppedReason) {
            const error = new Error(`Parallel dispatch stopped after an earlier transaction failed: ${stoppedReason}`);
            error.code = "PARALLEL_DISPATCH_STOPPED";
            error.failureScope = "shared_context";
            throw error;
          }
          if (previousDispatchAt === null) return;
          const remaining = previousDispatchAt + staggerMs - Date.now();
          if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
        },
        afterDispatchAttempt: () => {
          previousDispatchAt = Date.now();
          release();
        },
        stop: (reason = "shared browser context or dispatch state is unsafe") => {
          stoppedReason ||= reason;
        },
        settled: async () => {
          await previousSlot;
          release();
        },
      };
    },
  };
}

function hasClosedContextEvidence(result) {
  const evidence = `${result.failure_code || ""} ${result.failure_reason || ""}`;
  return /(?:browser|context|target|page).*(?:closed|close|disconnect)|(?:closed|close|disconnect).*(?:browser|context|target|page)/i.test(evidence);
}

export async function runReviewBatch({ attached, outputDir, reviews, projectKey, repository, abortSignal, reopenPage, reopenIntervalMs = 300_000, captureMode = true, mode = "sequential", runTransaction = runReviewTransaction, closeContextFn = closeContext }) {
  const results = [];
  let cleanupError;
  let requestedCount = reviews?.length || 0;
  if (!SUPPORTED_BATCH_MODES.has(mode)) throw new Error(`Unsupported batch mode: ${mode}`);
  try {
    if (!attached?.context) throw new Error("attached authenticated context is required");
    const validatedReviews = validateReviewBatch(reviews, {
      projectKey: projectKey || attached.projectKey,
      repository: repository || attached.repository,
    });
    requestedCount = validatedReviews.length;
    const captureLock = mode === "parallel" ? createCaptureLock() : null;
    const dispatchGate = mode === "parallel" ? createParallelDispatchGate() : null;
    const runOne = (review, index) => {
      const transactionGate = dispatchGate?.for(index);
      return runTransaction(attached.context, {
        ...review,
        reviewIndex: review.reviewIndex ?? index,
        outputDir,
        abortSignal,
        reopenPage,
        reopenIntervalMs,
        captureMode,
        captureLock,
        dispatchGate: transactionGate,
      }).finally(() => transactionGate?.settled());
    };

    if (mode === "parallel") {
      const transactions = [];
      for (let index = 0; index < validatedReviews.length; index += 1) {
        transactions.push(runOne(validatedReviews[index], index));
      }
      const settled = await Promise.allSettled(transactions);
      for (let index = 0; index < settled.length; index += 1) {
        const outcome = settled[index];
        if (outcome.status === "fulfilled") {
          results.push(outcome.value);
          continue;
        }
        const review = validatedReviews[index];
        const result = createResult({ ...review, reviewIndex: review.reviewIndex ?? index });
        result.transaction_started = true;
        result.status = "incomplete";
        result.failure_code = outcome.reason?.code || null;
        result.failure_scope = outcome.reason?.failureScope || "review";
        result.failure_stage = "batch";
        result.failure_reason = `Transaction rejected unexpectedly: ${errorMessage(outcome.reason)}`;
        result.submission_attempted = outcome.reason?.submissionAttempted === true;
        result.submission = result.submission_attempted ? "ambiguous" : "not_started";
        result.dispatch_state = outcome.reason?.dispatchState
          || (result.submission_attempted ? "possibly_dispatched" : "not_dispatched");
        result.output_dir = review.runOutputDir ? relative(process.cwd(), resolve(review.runOutputDir)) : null;
        if (review.runOutputDir) await writeResult(review.runOutputDir, result).catch(() => {});
        results.push(result);
      }
    } else {
      for (let index = 0; index < validatedReviews.length; index += 1) {
        const review = validatedReviews[index];
        const result = await runOne(review, index);
        results.push(result);
          const mayContinueAfterIsolatedReviewFailure = result.status !== "completed"
          && result.failure_scope === "review"
          && !hasClosedContextEvidence(result)
          && result.cleanup_status === "completed"
          && result.cleanup_warning == null;
        const sharedContextUnavailable = result.failure_scope === "shared_context"
          || result.cleanup_status === "failed";
        if (sharedContextUnavailable || (result.status !== "completed" && !mayContinueAfterIsolatedReviewFailure)) {
          for (let skippedIndex = index + 1; skippedIndex < validatedReviews.length; skippedIndex += 1) {
            const skippedReview = validatedReviews[skippedIndex];
            results.push({
              ...createResult({ ...skippedReview, reviewIndex: skippedReview.reviewIndex ?? skippedIndex }),
              status: "skipped",
              output_dir: skippedReview.runOutputDir ? relative(process.cwd(), skippedReview.runOutputDir) : null,
              failure_scope: "shared_context",
              failure_stage: "batch",
              failure_reason: `Skipped after review ${index + 1} stopped the shared batch`,
            });
            if (skippedReview.runOutputDir) {
              await writeResult(skippedReview.runOutputDir, results.at(-1)).catch(() => {});
            }
          }
          break;
        }
      }
    }
  } finally {
    if (attached) {
      try {
        await closeContextFn(attached);
      } catch (error) {
        cleanupError = error;
      }
    }
  }
  if (cleanupError) {
    for (const result of results) {
      if (!result.output_dir) continue;
      try {
        await persistCleanupFailure(result, resolve(result.output_dir), errorMessage(cleanupError));
      } catch {
        // Preserve the batch cleanup error even if a partial result cannot be rewritten.
      }
    }
    const batchError = new Error(`Batch context cleanup failed: ${errorMessage(cleanupError)}`);
    batchError.cause = cleanupError;
    batchError.results = results;
    batchError.summary = {
      ...summarizeBatchResults(results, requestedCount),
      status: "incomplete",
      cleanup_status: "failed",
      cleanup_warning: errorMessage(cleanupError),
      failure_stage: "cleanup",
      failure_reason: errorMessage(cleanupError),
    };
    throw batchError;
  }
  return results;
}

async function allocateReviewArtifacts(
  reviews,
  parentDir,
  { createDirectory = createRunOutputDirectory, persistResult = writeResult } = {},
) {
  const allocated = [];
  try {
    for (let index = 0; index < reviews.length; index += 1) {
      const review = reviews[index];
      const { outputDir, runId } = await createDirectory(parentDir);
      const allocatedReview = { ...review, reviewIndex: review.reviewIndex ?? index, runId, runOutputDir: outputDir };
      allocated.push(allocatedReview);
      const initial = createResult(allocatedReview);
      await persistResult(outputDir, initial);
    }
    return allocated;
  } catch (error) {
    error.allocatedReviews = allocated;
    throw error;
  }
}

async function settleArtifactAllocationFailure(reviews, allocatedReviews, failureReason) {
  const allocatedByIndex = new Map(allocatedReviews.map((review) => [review.reviewIndex, review]));
  const results = reviews.map((review, index) => {
    const allocated = allocatedByIndex.get(review.reviewIndex ?? index);
    const result = createResult({ ...review, runId: allocated?.runId, reviewIndex: review.reviewIndex ?? index });
    result.status = "blocked";
    result.output_dir = allocated?.runOutputDir ? relative(process.cwd(), allocated.runOutputDir) : null;
    result.failure_scope = "artifacts";
    result.failure_stage = "artifacts";
    result.failure_reason = `Review artifacts could not be allocated before dispatch: ${failureReason}`;
    return { result, allocated };
  });
  await Promise.all(results.map(async ({ result, allocated }) => {
    if (allocated?.runOutputDir) await writeResult(allocated.runOutputDir, result).catch(() => {});
  }));
  return results.map(({ result }) => result);
}

async function persistBatchSummary(outputDir, summary) {
  await atomicWrite(join(resolve(outputDir), "batch-result.json"), `${JSON.stringify(summary, null, 2)}\n`);
}

export async function main(argv, dependencies = {}) {
  if (argv.length === 1 && ["-h", "--help"].includes(argv[0])) {
    console.log(USAGE);
    return 0;
  }

  const openContextForReview = dependencies.openReviewContext || openReviewContext;
  const closeAttachedContext = dependencies.closeContext || closeContext;
  const installCleanup = dependencies.installTerminationCleanup || installTerminationCleanup;
  const runBatch = dependencies.runReviewBatch || runReviewBatch;
  const runTransaction = dependencies.runReviewTransaction || runReviewTransaction;

  const options = parseArguments(argv);
  let reviews;
  if (options.batchFile) {
    reviews = await readBatchReviews(options.batchFile);
  } else {
    const prompt = options.promptFile ? await readFile(options.promptFile, "utf8") : "";
    const provenance = validateReviewProvenance({
      repository: options.repository,
      commitSha: options.commitSha,
      reviewUrls: options.reviewUrls,
      prompt,
      requirePrompt: !options.existingConversationUrl,
    });
    reviews = [{
      effort: options.effort,
      model: options.model,
      prompt,
      promptFile: options.promptFile || null,
      ...provenance,
      existingConversationUrl: options.existingConversationUrl,
    }];
  }
  if (!options.batchFile && !reviews[0].existingConversationUrl && !reviews[0].prompt.trim()) usageError("Prompt file must not be empty");

  const projectKeys = [...new Set(reviews.map((review) => review.projectKey))];
  if (options.userDataDir) {
    if (projectKeys.length !== 1) usageError("Owned-profile batches must target one repository-derived project key");
    if (options.projectKey?.toLowerCase() !== projectKeys[0]) {
      usageError(`--project-key must match the repository-derived project key: ${projectKeys[0]}`);
    }
  }
  const captureOnly = reviews.length > 0 && reviews.every((review) => Boolean(review.existingConversationUrl));
  const reopenIntervalMs = captureOnly && !options.reopenIntervalProvided
    ? 0
    : options.reopenIntervalMs;
  const contextOptions = {
    ...options,
    projectKey: options.projectKey || projectKeys[0],
    repository: reviews[0].repository,
    initialUrl: reviews.length === 1 ? reviews[0].existingConversationUrl : undefined,
    captureOnly,
  };

  if (options.batchFile) {
    reviews = validateReviewBatch(reviews, {
      projectKey: contextOptions.projectKey,
      repository: contextOptions.repository,
    });
  }

  let result;
  let attached;
  let removeTerminationCleanup = () => {};
  let terminationCode = null;
  let terminationCleanupInstalledDuringOpen = false;
  let batchOwnsContextCleanup = false;
  const reviewAbortController = new AbortController();

  try {
    try {
      reviews = await allocateReviewArtifacts(reviews, options.outputDir, {
        createDirectory: dependencies.createRunOutputDirectory,
        persistResult: dependencies.writeResult,
      });
    } catch (error) {
      const allocationResults = await settleArtifactAllocationFailure(
        reviews,
        error.allocatedReviews || [],
        errorMessage(error),
      );
      error.artifactAllocation = true;
      error.results = allocationResults;
      throw error;
    }
    attached = await openContextForReview(contextOptions, {
      onContextOpened: (ownedContext) => {
        removeTerminationCleanup = installCleanup(ownedContext, closeAttachedContext, () => reviewAbortController.abort());
        terminationCleanupInstalledDuringOpen = true;
        return removeTerminationCleanup;
      },
      signal: reviewAbortController.signal,
    });
    throwIfReviewInterrupted(reviewAbortController.signal);
    if (!terminationCleanupInstalledDuringOpen) {
      removeTerminationCleanup = installCleanup(attached, closeAttachedContext, () => reviewAbortController.abort());
    }
    const reopenPage = async ({ conversationUrl, page, deadlineAt } = {}) => {
      const preferredPage = page || attached.reviewPage || attached.context?.pages?.()[0];
      const capturePage = preferredPage && !isPageClosed(preferredPage)
        ? preferredPage
        : await attached.context.newPage();
      let navigationCompleted = false;
      if (conversationUrl) {
        const timeoutMs = Number.isFinite(deadlineAt)
          ? Math.max(1, deadlineAt - Date.now())
          : CAPTURE_PAGE_READY_TIMEOUT_MS;
        navigationCompleted = await navigateToConversation(capturePage, conversationUrl, { timeoutMs });
      }
      return { page: capturePage, navigationCompleted };
    };
    if (options.batchFile) {
      batchOwnsContextCleanup = true;
      result = summarizeBatchResults(await runBatch({
        attached,
        outputDir: options.outputDir,
        reviews,
        projectKey: contextOptions.projectKey,
        repository: contextOptions.repository,
        abortSignal: reviewAbortController.signal,
        closeContextFn: removeTerminationCleanup.closeOnce,
        reopenPage,
        reopenIntervalMs,
        mode: options.mode,
        captureMode: true,
      }));
      try {
        await persistBatchSummary(options.outputDir, result);
      } catch (error) {
        result = {
          ...result,
          status: "incomplete",
          failure_scope: "artifacts",
          failure_stage: "batch_summary",
          failure_reason: `Batch summary persistence failed: ${errorMessage(error)}`,
          batch_summary_persisted: false,
        };
      }
    } else {
      result = await runTransaction(attached.context, {
        effort: options.effort,
        model: options.model,
        outputDir: options.outputDir,
        prompt: reviews[0].prompt,
        promptFile: reviews[0].promptFile,
        repository: reviews[0].repository,
        commitSha: reviews[0].commitSha,
        reviewUrls: reviews[0].reviewUrls,
        existingConversationUrl: reviews[0].existingConversationUrl,
        reviewPage: attached.reviewPage,
        reopenPage,
        reopenIntervalMs,
        runId: reviews[0].runId,
        runOutputDir: reviews[0].runOutputDir,
        abortSignal: reviewAbortController.signal,
        captureMode: true,
      });
    }
  } catch (error) {
    if (attached && !batchOwnsContextCleanup) {
      try {
        if (removeTerminationCleanup.closeOnce) await removeTerminationCleanup.closeOnce();
        else await closeAttachedContext(attached);
        error.cleanupAttempted = true;
      } catch (cleanupError) {
        error.cleanupAttempted = true;
        error.cleanupError ||= cleanupError;
      }
    }
    const startupInterrupted = error?.code === "REVIEW_INTERRUPTED";
    const startupCleanupStatus = error?.cleanupError
      ? "failed"
      : error?.cleanupAttempted
        ? "completed"
        : "not_started";
    const startupCleanupWarning = error?.cleanupError ? errorMessage(error.cleanupError) : null;
    if (options.batchFile && error.artifactAllocation && Array.isArray(error.results)) {
      result = {
        ...summarizeBatchResults(error.results, reviews.length),
        status: "blocked",
        failure_scope: "artifacts",
        failure_stage: "artifacts",
        failure_reason: errorMessage(error),
      };
      await persistBatchSummary(options.outputDir, result).catch(() => {});
    } else if (!options.batchFile && error.artifactAllocation && Array.isArray(error.results)) {
      result = error.results[0];
    } else if (options.batchFile && Array.isArray(error.results)) {
      const cleanupReason = errorMessage(error.cause || error);
      result = {
        ...(error.summary || summarizeBatchResults(error.results)),
        status: "incomplete",
        cleanup_status: "failed",
        cleanup_warning: cleanupReason,
        failure_stage: "cleanup",
        failure_reason: cleanupReason,
      };
      await persistBatchSummary(options.outputDir, result).catch(() => {});
    } else if (options.batchFile) {
      const reason = errorMessage(error);
      const skipped = await Promise.all(reviews.map(async (review, index) => {
        const resultPath = join(resolve(review.runOutputDir), "result.json");
        try {
          const persisted = JSON.parse(await readFile(resultPath, "utf8"));
          if (persisted?.transaction_started
            || persisted?.submission_attempted
            || persisted?.completion !== "not_started"
            || persisted?.status === "completed") {
            return {
              ...persisted,
              output_dir: persisted.output_dir || relative(process.cwd(), review.runOutputDir),
            };
          }
        } catch {
          // Synthesize a skipped record when no durable transaction state exists.
        }
        const skippedResult = {
          ...createResult({ ...review, reviewIndex: review.reviewIndex ?? index }),
          status: "skipped",
          output_dir: relative(process.cwd(), review.runOutputDir),
          failure_code: error.code || null,
          failure_scope: "shared_context",
          failure_stage: startupInterrupted ? "startup" : "browser",
          failure_reason: startupInterrupted
            ? reason
            : `Skipped because the shared batch context was unavailable: ${reason}`,
          visible_evidence: error.visibleEvidence || null,
          cleanup_status: startupCleanupStatus,
          cleanup_warning: startupCleanupWarning,
        };
        await writeResult(review.runOutputDir, skippedResult).catch(() => {});
        return skippedResult;
      }));
      result = {
        ...summarizeBatchResults(skipped, reviews.length),
        status: startupInterrupted || startupCleanupWarning ? "incomplete" : "blocked",
        failure_code: error.code || null,
        failure_scope: "shared_context",
        failure_stage: startupInterrupted ? "startup" : "browser",
        failure_reason: reason,
        cleanup_status: startupCleanupStatus,
        cleanup_warning: startupCleanupWarning,
      };
      await persistBatchSummary(options.outputDir, result).catch(() => {});
    } else {
      result = {
        ...createResult({ ...reviews[0], reviewIndex: reviews[0].reviewIndex ?? 0 }),
        status: startupInterrupted || startupCleanupWarning ? "incomplete" : "blocked",
        output_dir: relative(process.cwd(), reviews[0].runOutputDir),
        failure_code: error.code || null,
        failure_scope: "shared_context",
        failure_stage: startupInterrupted ? "startup" : "browser",
        failure_reason: errorMessage(error),
        visible_evidence: error.visibleEvidence || null,
        cleanup_status: startupCleanupStatus,
        cleanup_warning: startupCleanupWarning,
      };
      await writeResult(reviews[0].runOutputDir, result).catch(() => {});
    }
  } finally {
    terminationCode = removeTerminationCleanup.getSignalCode?.() || null;
    removeTerminationCleanup();
    try {
      if (attached && !batchOwnsContextCleanup) {
        if (removeTerminationCleanup.closeOnce) {
          await removeTerminationCleanup.closeOnce(attached);
        } else {
          await closeAttachedContext(attached);
        }
      }
    } catch (error) {
      const cleanupReason = error instanceof Error ? error.message : String(error);
      if (!result) {
        result = {
          ...createResult(options),
          status: "incomplete",
          failure_scope: "shared_context",
          failure_stage: "cleanup",
          failure_reason: cleanupReason,
          output_dir: null,
        };
      } else {
        if (result.status === "completed") result.status = "incomplete";
        result.failure_stage = "cleanup";
        result.failure_reason = `${result.failure_reason || ""}${result.failure_reason ? "; " : ""}context cleanup failed: ${cleanupReason}`;
        result.cleanup_status = "failed";
        result.cleanup_warning = cleanupReason;
      }
      if (result.output_dir) {
        await persistCleanupFailure(result, resolve(result.output_dir), cleanupReason).catch(() => {});
      }
    }
  }

  console.log(JSON.stringify(result));
  const exitCode = result.status === "completed" ? 0 : 1;
  return terminationCode || exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
