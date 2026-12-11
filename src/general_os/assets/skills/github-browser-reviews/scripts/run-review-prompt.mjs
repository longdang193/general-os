import { MENU_TRANSITION_TIMEOUT_MS, selectReviewModel } from "./select-review-model.mjs";

const CHATGPT_URL = "https://chatgpt.com/";
export const UI_ACTION_TIMEOUT_MS = 5000;
export const COMPOSER_READINESS_TIMEOUT_MS = 30000;
export const SUBMISSION_ACK_TIMEOUT_MS = 2000;
export const SUBMISSION_ACK_POLL_MS = 50;
export const SUBMITTED_TURN_ID_TIMEOUT_MS = 2000;
export const AMBIGUOUS_DISPATCH_TIMEOUT_MS = 15000;
export const CAPTURE_PAGE_READY_TIMEOUT_MS = 15000;
const CAPTURE_PAGE_POLL_MS = 100;
export const ASSISTANT_TURN_SELECTOR = '[data-message-author-role="assistant"]:visible:not([data-message-author-role="assistant"] [data-message-author-role="assistant"]), [data-response-body]:visible';
const ASSISTANT_TURN_SELECTORS = [ASSISTANT_TURN_SELECTOR];
const USER_TURN_SELECTOR = '[data-message-author-role="user"]:visible:not([data-message-author-role="user"] [data-message-author-role="user"]), [data-user-message-bubble="true"]:visible';
export const INTERRUPTION_PATTERN = /(?:something went wrong|network error|response interrupted|stopped responding)/i;
export const INTERRUPTION_UI_SELECTOR = '[data-testid="conversation-turn-error"]:visible, [data-testid="response-error"]:visible, [data-testid="error-message"]:visible';
const GENERIC_ALERT_SELECTOR = '[role="alert"]:visible';
export const COMPLETION_TIMEOUT_MS = 900000;
export const PROFILE_REOPEN_INTERVAL_MS = 300000;
const COMPLETION_INITIAL_BACKOFF_MS = 250;
const COMPLETION_MAX_BACKOFF_MS = 1000;

export class ReviewPromptError extends Error {
  constructor(message, failureScope, cause) {
    super(message);
    this.name = "ReviewPromptError";
    this.failureScope = failureScope;
    if (cause) this.cause = cause;
  }
}
function withFailureScope(error, failureScope) {
  if (error?.failureScope) return error;
  const message = error instanceof Error ? error.message : String(error);
  const sharedScope = error?.code === "AUTHENTICATION_REQUIRED";
  const wrapped = new ReviewPromptError(message, sharedScope ? "shared_context" : failureScope, error);
  if (error && typeof error === "object") {
    wrapped.reviewPage = error.reviewPage;
    wrapped.reviewBaseline = error.reviewBaseline;
    wrapped.submissionAttempted = error.submissionAttempted === true;
    wrapped.dispatchState = error.dispatchState || null;
    wrapped.visibleEvidence = error.visibleEvidence || null;
    wrapped.code = error.code;
    wrapped.interruptionSnapshot = error.interruptionSnapshot;
    wrapped.promptDiagnostic = error.promptDiagnostic;
  }
  return wrapped;
}
function normalizeComposerText(value) {
  return value
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .split("\n")
    .map((line) => line.replace(/[\t ]+$/g, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}
function normalizePromptText(value) {
  return normalizeComposerText(value);
}
function normalizePromptForTurnComparison(value) {
  return normalizePromptText(value).replace(/[\t ]*([:;,])[\t ]*/g, "$1");
}
function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Review operation interrupted by termination signal");
  error.code = "REVIEW_INTERRUPTED";
  throw error;
}

function isNavigationTimeout(error) {
  return error?.name === "TimeoutError" || /navigation.*timeout|timeout.*navigation/i.test(error?.message || "");
}

export async function navigateToConversation(page, conversationUrl, {
  timeoutMs = CAPTURE_PAGE_READY_TIMEOUT_MS,
} = {}) {
  if (!page || !conversationUrl) return false;
  try {
    await page.goto(conversationUrl, {
      timeout: timeoutMs,
      waitUntil: "domcontentloaded",
    });
    return true;
  } catch (error) {
    if (!isNavigationTimeout(error)) throw error;
    return false;
  }
}

export function isChallengeEvidence(evidence) {
  const frameSources = Array.isArray(evidence?.frameSources) ? evidence.frameSources.join(" ") : "";
  const content = `${evidence?.currentUrl || ""} ${evidence?.pageTitle || ""} ${evidence?.visibleText || ""} ${frameSources}`;
  return /(?:cloudflare|challenge-platform|verify you are human|checking your browser|just a moment|human verification|invalid content type:\s*text\/html)/i.test(content);
}

export function hasVisibleStartupChallenge(evidence) {
  const title = evidence?.pageTitle?.trim() || "";
  const visibleText = evidence?.visibleText || "";
  return /^(?:just a moment(?:\.\.\.)?|checking your browser(?: before accessing)?(?:\.\.\.)?|attention required!?\s*\|\s*cloudflare)$/i.test(title)
    || /(?:checking your browser before accessing|verify (?:you are|that you are) human|human verification|complete the security check)/i.test(visibleText);
}

function assertPrompt(prompt) {
  if (typeof prompt !== "string" || prompt.trim() === "") {
    throw new Error("prompt must be a non-empty string");
  }
}

async function waitForVisibleComposer(composer) {
  try {
    await composer.waitFor({ state: "visible", timeout: COMPOSER_READINESS_TIMEOUT_MS });
    return await composer.isVisible();
  } catch {
    return false;
  }
}

async function assertComposerReadinessCanRetry(page) {
  const evidence = await captureVisibleEvidence(page).catch(() => null);
  if (evidence?.challengeDetected || isChallengeEvidence(evidence)) {
    const error = new ReviewPromptError("ChatGPT challenge page blocked the authenticated composer", "shared_context");
    error.code = "CHATGPT_CHALLENGE";
    error.visibleEvidence = evidence;
    throw error;
  }
  if (evidence?.loginVisible) {
    const error = new ReviewPromptError("ChatGPT authentication is required for the dedicated profile", "shared_context");
    error.code = "AUTHENTICATION_REQUIRED";
    error.visibleEvidence = evidence;
    throw error;
  }
}

export async function openChatGPT(page) {
  if (!page.url().startsWith("https://chatgpt.com/")) {
    await page.goto(CHATGPT_URL, { timeout: COMPOSER_READINESS_TIMEOUT_MS });
  }

  const composer = page.getByRole("textbox", { name: "Ask ChatGPT" }).first();
  if (await waitForVisibleComposer(composer)) return composer;

  await assertComposerReadinessCanRetry(page);
  if (typeof page.reload === "function") {
    try {
      await page.reload({ timeout: COMPOSER_READINESS_TIMEOUT_MS, waitUntil: "domcontentloaded" });
    } catch {
      // Continue to the bounded post-refresh readiness check.
    }
    if (await waitForVisibleComposer(composer)) return composer;
  }

  await assertComposerReadinessCanRetry(page);
  const error = new ReviewPromptError(
    "Could not find the ChatGPT message composer in the current browser session. Verify that ChatGPT is open, fully loaded, and signed in.",
    "review",
  );
  error.code = "COMPOSER_UNAVAILABLE";
  error.visibleEvidence = await captureVisibleEvidence(page).catch(() => null);
  throw error;
}

export async function captureVisibleEvidence(page) {
  if (!page) return null;
  let currentUrl = null;
  try {
    currentUrl = typeof page.url === "function" ? page.url() : null;
  } catch {
    currentUrl = null;
  }
  let visibleText = "";
  try {
    visibleText = (await page.locator("body").innerText({ timeout: UI_ACTION_TIMEOUT_MS }))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 4000);
  } catch {
    visibleText = "";
  }
  let pageTitle = "";
  try {
    pageTitle = typeof page.title === "function" ? await page.title() : "";
  } catch {
    pageTitle = "";
  }
  let frameSources = [];
  try {
    frameSources = await page.locator("iframe").evaluateAll((elements) => elements
      .map((element) => element.getAttribute("src") || "")
      .filter(Boolean)
      .slice(0, 20));
  } catch {
    frameSources = [];
  }
  let composerVisible = false;
  try {
    composerVisible = await page.getByRole("textbox", { name: "Ask ChatGPT" }).first().isVisible();
  } catch {
    composerVisible = false;
  }
  let loginVisible = false;
  try {
    loginVisible = await page.getByRole("button", { name: /^(Log in|Sign up)$/i }).first().isVisible();
  } catch {
    loginVisible = false;
  }
  const evidence = {
    currentUrl,
    pageTitle,
    visibleText,
    frameSources,
    composerVisible,
    loginVisible,
  };
  evidence.challengeDetected = isChallengeEvidence(evidence);
  return evidence;
}

export async function ensureChatGPTPage(page) {
  if (!page.url().startsWith("https://chatgpt.com/")) {
    await page.goto(CHATGPT_URL, {
      timeout: COMPOSER_READINESS_TIMEOUT_MS,
      waitUntil: "domcontentloaded",
    });
  }
  return page;
}

export async function preflightAuthenticatedContext(context, existingPage = null) {
  let page;
  let failure;
  const ownsPage = !existingPage;
  try {
    page = existingPage || await context.newPage();
    await ensureChatGPTPage(page);
    const evidence = await captureVisibleEvidence(page);
    if (evidence?.challengeDetected && !evidence.composerVisible) {
      const error = new ReviewPromptError("ChatGPT challenge page blocked the authenticated profile", "shared_context");
      error.code = "CHATGPT_CHALLENGE";
      error.visibleEvidence = evidence;
      throw error;
    }
    if (evidence?.loginVisible) {
      const error = new ReviewPromptError("ChatGPT authentication is required for the dedicated profile", "shared_context");
      error.code = "AUTHENTICATION_REQUIRED";
      error.visibleEvidence = evidence;
      throw error;
    }
  } catch (error) {
    failure = withFailureScope(error, "shared_context");
  }

  if (failure && page) {
    failure.visibleEvidence = await captureVisibleEvidence(page);
  }

  try {
    if (ownsPage && page) await page.close();
  } catch (error) {
    failure ||= withFailureScope(error, "shared_context");
  }

  if (failure) throw failure;
  return { authenticated: true };
}

export async function preflightCaptureContext(context, existingPage = null) {
  let page;
  const ownsPage = !existingPage;
  try {
    page = existingPage || await context.newPage();
    const evidence = await captureVisibleEvidence(page);
    if (evidence?.challengeDetected) {
      const error = new ReviewPromptError("ChatGPT challenge page blocked the capture profile", "shared_context");
      error.code = "CHATGPT_CHALLENGE";
      error.visibleEvidence = evidence;
      throw error;
    }
    if (evidence?.loginVisible) {
      const error = new ReviewPromptError("ChatGPT authentication is required for the capture profile", "shared_context");
      error.code = "AUTHENTICATION_REQUIRED";
      error.visibleEvidence = evidence;
      throw error;
    }
    return { authenticated: true };
  } finally {
    if (ownsPage && page) await page.close().catch(() => {});
  }
}

/**
 * Open a new ChatGPT tab from an existing authenticated Playwright context.
 * The context must already own the user's authenticated session.
 */
export async function openReviewTab(context, { conversationUrl = null } = {}) {
  let page;
  try {
    page = await context.newPage();
  } catch (error) {
    throw withFailureScope(error, "shared_context");
  }
  try {
    if (conversationUrl) {
      await navigateToConversation(page, conversationUrl);
    } else {
      await page.goto(CHATGPT_URL, { timeout: COMPOSER_READINESS_TIMEOUT_MS });
    }
    return page;
  } catch (error) {
    const visibleEvidence = await captureVisibleEvidence(page).catch(() => null);
    const failureScope = isChallengeEvidence(visibleEvidence) ? "shared_context" : "review";
    const scopedError = withFailureScope(error, failureScope);
    if (visibleEvidence) scopedError.visibleEvidence = visibleEvidence;
    await page.close().catch(() => {});
    throw scopedError;
  }
}

async function closeModelMenu(page) {
  const menu = page.getByRole("menu", { name: "Select ChatGPT model" }).first();
  if (!(await menu.isVisible())) return;

  await page.keyboard.press("Escape", { timeout: MENU_TRANSITION_TIMEOUT_MS });
  await menu.waitFor({ state: "hidden", timeout: MENU_TRANSITION_TIMEOUT_MS });
}

export function extractConversationIdentity(url) {
  if (typeof url !== "string") return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!(parsed.protocol === "https:" && ["chatgpt.com", "www.chatgpt.com"].includes(parsed.hostname))) return null;
  const match = parsed.pathname.match(/^\/c\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function isSyntheticConversationId(value) {
  return typeof value === "string" && value.startsWith("local-chatgpt:");
}

function readPageUrl(page, fallback = null) {
  try {
    return typeof page?.url === "function" ? page.url() : fallback;
  } catch {
    return fallback;
  }
}

function matchesConversationUrl(currentUrl, expectedUrl) {
  if (!expectedUrl) return true;
  const currentId = extractConversationIdentity(currentUrl);
  const expectedId = extractConversationIdentity(expectedUrl);
  return Boolean(currentId && expectedId && currentId === expectedId);
}

export function normalizeExistingConversationUrl(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("existing conversation URL must be a non-empty ChatGPT conversation URL");
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error(`Invalid existing conversation URL: ${value}`);
  }
  if (!(parsed.protocol === "https:" && ["chatgpt.com", "www.chatgpt.com"].includes(parsed.hostname))) {
    throw new Error(`Existing conversation URL must use https://chatgpt.com/c/<id>: ${value}`);
  }
  const conversationId = extractConversationIdentity(parsed.href);
  const pathConversationId = parsed.pathname.replace(/^\/c\//, "").replace(/\/+$/g, "");
  let decodedPathConversationId = null;
  try {
    decodedPathConversationId = decodeURIComponent(pathConversationId);
  } catch {
    // Keep invalid route segments on the existing validation failure path.
  }
  if (!conversationId || !pathConversationId || pathConversationId.includes("/") || decodedPathConversationId !== conversationId) {
    throw new Error(`Existing conversation URL must use https://chatgpt.com/c/<id>: ${value}`);
  }
  if (isSyntheticConversationId(conversationId)) {
    throw new Error(`Existing conversation URL must use a canonical ChatGPT conversation URL: ${value}`);
  }
  return `https://chatgpt.com/c/${encodeURIComponent(conversationId)}`;
}

export async function readVisibleInterruption(page) {
  const interruption = page.locator(INTERRUPTION_UI_SELECTOR).first();
  if ((await interruption.count()) > 0 && await interruption.isVisible()) return true;

  const alert = page.locator(GENERIC_ALERT_SELECTOR).first();
  if ((await alert.count()) === 0 || !(await alert.isVisible())) return false;
  return INTERRUPTION_PATTERN.test(normalizeComposerText(await alert.innerText({ timeout: UI_ACTION_TIMEOUT_MS })));
}

async function readVisibleAssistantMessage(page, { includeText = true } = {}) {
  for (const selector of ASSISTANT_TURN_SELECTORS) {
    const turns = page.locator(selector);
    let snapshots;
    if (typeof turns.evaluateAll === "function") {
      snapshots = await turns.evaluateAll((elements, readText) => {
        // Prefer the outer logical turn; nested response-body nodes are often status fragments.
        const outerElements = elements.filter((element, index) => !elements.some((other, otherIndex) => (
          otherIndex !== index
          && typeof other.contains === "function"
          && other.contains(element)
        )));
        return outerElements.map((element) => ({
          assistantMessageId: ["data-message-id", "data-turn-id", "data-chatgpt-selection-message-id", "data-response-body", "data-testid", "id"]
            .map((attribute) => element.getAttribute(attribute))
            .find(Boolean) || null,
          assistantText: readText ? (element.innerText || "").trim() : "",
        }));
      }, includeText);
    } else {
      const count = await turns.count();
      if (count === 0) continue;

      const selected = turns.nth(count - 1);
      let assistantMessageId = null;
      for (const attribute of ["data-message-id", "data-turn-id", "data-testid", "id"]) {
        const value = await selected.getAttribute(attribute, { timeout: UI_ACTION_TIMEOUT_MS });
        if (value) {
          assistantMessageId = value;
          break;
        }
      }

      snapshots = [{
        assistantMessageId,
        assistantText: includeText ? (await selected.innerText({ timeout: UI_ACTION_TIMEOUT_MS })).trim() : "",
      }];
    }

    if (snapshots.length === 0) continue;

    const selected = snapshots[snapshots.length - 1];
    return {
      assistantMessageId: selected.assistantMessageId || `visible-assistant-turn-${snapshots.length - 1}`,
      assistantText: selected.assistantText,
      assistantTurnCount: snapshots.length,
    };
  }

  return {
    assistantMessageId: null,
    assistantText: "",
    assistantTurnCount: 0,
  };
}

async function waitForCaptureDelay(delayMs, signal, onTick) {
  const deadline = Date.now() + delayMs;
  while (Date.now() < deadline) {
    await new Promise((resolveDelay) => {
      let timer;
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", finish);
        resolveDelay();
      };
      timer = setTimeout(finish, Math.min(CAPTURE_PAGE_POLL_MS, deadline - Date.now()));
      signal?.addEventListener?.("abort", finish, { once: true });
    });
    throwIfAborted(signal);
    await onTick?.();
  }
}

async function waitForCapturePageReady(page, conversationUrl, {
  submittedPrompt = null,
  submittedUserTurnId = null,
  deadlineAt = null,
  signal,
} = {}) {
  const deadline = deadlineAt || Date.now() + CAPTURE_PAGE_READY_TIMEOUT_MS;
  let previousSample = null;
  let lastRouteVerifiedSample = null;
  let lastRouteReadSample = null;
  let stableSampleCount = 0;
  const preserveLastSample = (error) => {
    if (!lastRouteVerifiedSample) return;
    const responseTurnObserved = lastRouteVerifiedSample.responseTurnObserved === true;
    const response = responseTurnObserved ? lastRouteVerifiedSample.assistantText : "";
    error.interruptionSnapshot = {
      ...lastRouteVerifiedSample,
      conversationId: extractConversationIdentity(lastRouteVerifiedSample.currentUrl),
      assistantText: response,
      response,
      responseTurnObserved,
      checkpointAccepted: responseTurnObserved,
    };
  };
  const waitForNextSample = async (remaining) => {
    try {
      await page.waitForTimeout(Math.min(CAPTURE_PAGE_POLL_MS, remaining));
    } catch (error) {
      preserveLastSample(error);
      throw error;
    }
  };
  if (typeof page.waitForLoadState === "function") {
    try {
      await page.waitForLoadState("domcontentloaded", {
        timeout: Math.max(1, deadline - Date.now()),
      });
    } catch {
      // The bounded extraction below still provides the best available capture.
    }
  }

  let assistant;
  while (true) {
    try {
      throwIfAborted(signal);
    } catch (error) {
      preserveLastSample(error);
      throw error;
    }
    const routeBeforeRead = readPageUrl(page);
    try {
      assistant = await readVisibleAssistantMessage(page, { includeText: true });
    } catch {
      // The SPA can navigate after DOMContentLoaded; keep the bounded capture alive.
      const remaining = deadline - Date.now();
      if (remaining <= 0 || typeof page.waitForTimeout !== "function") {
        const currentUrl = readPageUrl(page);
        if (lastRouteVerifiedSample && matchesConversationUrl(currentUrl, conversationUrl)) {
          return lastRouteVerifiedSample;
        }
        if (lastRouteReadSample && matchesConversationUrl(currentUrl, conversationUrl)) return lastRouteReadSample;
        return { assistantMessageId: null, assistantText: "", assistantTurnCount: 0, conversationMatches: false, assistantTextObserved: false };
      }
      await waitForNextSample(remaining);
      continue;
    }
    const currentUrl = readPageUrl(page);
    const sameConversation = matchesConversationUrl(routeBeforeRead, conversationUrl)
      && matchesConversationUrl(currentUrl, conversationUrl)
      && matchesConversationUrl(routeBeforeRead, currentUrl);
    if (!sameConversation) {
      previousSample = null;
      lastRouteVerifiedSample = null;
      lastRouteReadSample = null;
      stableSampleCount = 0;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || typeof page.waitForTimeout !== "function") {
        return { ...assistant, conversationMatches: false, responseTurnObserved: false, stableSampleCount, assistantTextObserved: false };
      }
      await page.waitForTimeout(Math.min(CAPTURE_PAGE_POLL_MS, remaining));
      continue;
    }
    const conversationTurnState = submittedPrompt || submittedUserTurnId
      ? await readVisibleConversationTurnState(page)
      : null;
    const submittedTurnObserved = await hasSubmittedUserTurn(page, submittedPrompt, submittedUserTurnId);
    const responseTurnObserved = !(submittedPrompt || submittedUserTurnId)
      || submittedTurnObserved && matchesSubmittedTurnAssociation(
        conversationTurnState,
        submittedPrompt,
        submittedUserTurnId,
      );
    const sameSample = previousSample
      && previousSample.assistantMessageId === assistant.assistantMessageId
      && previousSample.assistantText === assistant.assistantText;
    stableSampleCount = sameSample ? stableSampleCount + 1 : 1;
    previousSample = assistant;
    const routeSample = {
      ...assistant,
      conversationMatches: true,
      responseTurnObserved,
      stableSampleCount,
      currentUrl,
      assistantTextObserved: assistant.assistantTurnCount > 0,
    };
    lastRouteReadSample = routeSample;
    if (assistant.assistantText?.trim()) {
      lastRouteVerifiedSample = routeSample;
    }
    if (responseTurnObserved && assistant.assistantText?.trim()) {
      return { ...routeSample, responseTurnObserved: true };
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0 || typeof page.waitForTimeout !== "function") {
      return lastRouteVerifiedSample || lastRouteReadSample || routeSample;
    }
    await waitForNextSample(remaining);
  }
}

async function hasSubmittedUserTurn(page, prompt, submittedUserTurnId = null) {
  if (!prompt && !submittedUserTurnId) return true;
  try {
    const turns = page.locator(USER_TURN_SELECTOR);
    const snapshots = await turns.evaluateAll((elements) => elements.map((element) => ({
      id: element.getAttribute("data-message-id")
        || element.getAttribute("data-user-message-id")
        || element.getAttribute("data-turn-id")
        || element.getAttribute("data-chatgpt-selection-message-id")
        || null,
      text: element.innerText || "",
    })));
    if (submittedUserTurnId && snapshots.some((snapshot) => snapshot.id === submittedUserTurnId)) return true;
    if (!prompt) return false;
    const expectedPrompt = normalizePromptForTurnComparison(prompt);
    return snapshots.some((snapshot) => normalizePromptForTurnComparison(snapshot.text).includes(expectedPrompt));
  } catch {
    return false;
  }
}

async function readVisibleUserTurnCount(page) {
  try {
    return await page.locator(USER_TURN_SELECTOR).count();
  } catch {
    return null;
  }
}

async function hasStructuralSubmissionAcknowledgement(page, composer, baselineUserTurnCount, baselineConversationId) {
  const composerText = await readComposerText(composer).catch(() => null);
  if (composerText !== null && composerText.trim() === "") return true;

  const userTurnCount = await readVisibleUserTurnCount(page);
  if (baselineUserTurnCount !== null && userTurnCount !== null && userTurnCount > baselineUserTurnCount) return true;

  const conversationId = extractConversationIdentity(readPageUrl(page));
  return Boolean(conversationId
    && !isSyntheticConversationId(conversationId)
    && conversationId !== baselineConversationId);
}

async function readVisibleConversationTurnState(page) {
  try {
    if (typeof page.evaluate === "function") {
      return await page.evaluate(() => {
        const candidates = Array.from(document.querySelectorAll(
          '[data-message-author-role="user"], [data-message-author-role="assistant"], [data-user-message-bubble="true"], [data-response-body]',
        ));
        const isVisible = (element) => {
          const style = getComputedStyle(element);
          return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
        };
        const turns = candidates.filter((element, index) => {
          if (!isVisible(element) || candidates.indexOf(element) !== index) return false;
          const role = element.getAttribute("data-message-author-role")
            || (element.hasAttribute("data-user-message-bubble") ? "user" : null)
            || (element.hasAttribute("data-response-body") ? "assistant" : null);
          if (!role) return false;
          const parentRole = element.parentElement?.closest("[data-message-author-role]")?.getAttribute("data-message-author-role");
          return role !== parentRole;
        }).map((element) => ({
          role: element.getAttribute("data-message-author-role")
            || (element.hasAttribute("data-user-message-bubble") ? "user" : "assistant"),
          id: ["data-message-id", "data-user-message-id", "data-turn-id", "data-chatgpt-selection-message-id"]
            .map((attribute) => element.getAttribute(attribute))
            .find(Boolean) || null,
          text: element.innerText || "",
        }));
        const latestUserIndex = turns.findLastIndex((turn) => turn.role === "user");
        const latestAssistantIndex = turns.findLastIndex((turn) => turn.role === "assistant");
        const latestAssistantPrecedingUser = latestAssistantIndex >= 0
          ? turns.slice(0, latestAssistantIndex).findLast((turn) => turn.role === "user") || null
          : null;
        const latestUser = latestUserIndex >= 0 ? turns[latestUserIndex] : null;
        const latestAssistant = latestAssistantIndex >= 0 ? turns[latestAssistantIndex] : null;
        return {
          userTurnCount: turns.filter((turn) => turn.role === "user").length,
          assistantTurnCount: turns.filter((turn) => turn.role === "assistant").length,
          latestAssistantFollowsLatestUser: latestUserIndex >= 0
            && latestAssistantIndex > latestUserIndex,
          latestUserId: latestUser?.id || null,
          latestUserText: latestUser?.text || "",
          latestAssistantId: latestAssistant?.id || null,
          latestAssistantPrecedingUserId: latestAssistantPrecedingUser?.id || null,
          latestAssistantPrecedingUserText: latestAssistantPrecedingUser?.text || "",
        };
      });
    }

    return null;
  } catch {
    return null;
  }
}

function matchesSubmittedTurn(turnId, turnText, submittedPrompt, submittedUserTurnId) {
  if (submittedUserTurnId && turnId === submittedUserTurnId) return true;
  if (!submittedPrompt) return false;
  return normalizePromptForTurnComparison(turnText || "").includes(normalizePromptForTurnComparison(submittedPrompt));
}

function matchesSubmittedTurnAssociation(turnState, submittedPrompt, submittedUserTurnId, {
  requireAssistantAssociation = true,
  allowUnavailableState = false,
} = {}) {
  if (!submittedPrompt && !submittedUserTurnId) return true;
  // Legacy test doubles and older SPA selectors may not expose turn metadata.
  if (!turnState) return !requireAssistantAssociation || allowUnavailableState;
  const idKey = requireAssistantAssociation ? "latestAssistantPrecedingUserId" : "latestUserId";
  const textKey = requireAssistantAssociation ? "latestAssistantPrecedingUserText" : "latestUserText";
  const richStateAvailable = Object.prototype.hasOwnProperty.call(turnState, idKey)
    || Object.prototype.hasOwnProperty.call(turnState, textKey);
  if (richStateAvailable) return matchesSubmittedTurn(turnState[idKey], turnState[textKey], submittedPrompt, submittedUserTurnId);
  if (!requireAssistantAssociation || turnState.latestAssistantFollowsLatestUser === true) return true;
  return allowUnavailableState && (!Object.prototype.hasOwnProperty.call(turnState, "userTurnCount") || turnState.userTurnCount === null);
}

async function hasSubmittedTurnAssociation(page, submittedPrompt, submittedUserTurnId, options) {
  const submittedTurnObserved = await hasSubmittedUserTurn(page, submittedPrompt, submittedUserTurnId);
  if (!submittedTurnObserved) return false;
  return matchesSubmittedTurnAssociation(
    await readVisibleConversationTurnState(page),
    submittedPrompt,
    submittedUserTurnId,
    options,
  );
}

export async function readSubmittedUserTurnId(page, prompt, { timeoutMs = SUBMITTED_TURN_ID_TIMEOUT_MS } = {}) {
  if (!prompt) return null;
  const deadline = Date.now() + timeoutMs;
  const expectedPrompt = normalizePromptForTurnComparison(prompt);
  let firstAttempt = true;
  while (firstAttempt || Date.now() <= deadline) {
    firstAttempt = false;
    try {
      const turns = page.locator(USER_TURN_SELECTOR);
      const snapshots = await turns.evaluateAll((elements) => elements.map((element) => ({
        id: element.getAttribute("data-message-id")
          || element.getAttribute("data-user-message-id")
          || element.getAttribute("data-turn-id")
          || element.getAttribute("data-chatgpt-selection-message-id")
          || null,
        text: element.innerText || "",
      })));
      const submittedTurnId = snapshots
        .filter((snapshot) => snapshot.id && normalizePromptForTurnComparison(snapshot.text).includes(expectedPrompt))
        .at(-1)?.id || null;
      if (submittedTurnId) return submittedTurnId;
    } catch {
      // The SPA may replace the conversation turn while routing after dispatch.
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0 || typeof page.waitForTimeout !== "function") break;
    try {
      await page.waitForTimeout(Math.min(SUBMISSION_ACK_POLL_MS, remaining));
    } catch {
      // Navigation can interrupt the polling delay after dispatch.
      return null;
    }
  }
  return null;
}

async function readComposerText(composer) {
  try {
    return await composer.inputValue();
  } catch {
    // Contenteditable composers do not expose inputValue.
  }
  return composer.innerText();
}

async function createEmptyComposerError(composer, prompt) {
  const observedText = await readComposerText(composer).catch(() => "");
  const observed = normalizePromptText(observedText);
  const error = new Error("Composer was empty after filling the requested prompt");
  error.code = "COMPOSER_EMPTY";
  error.promptDiagnostic = {
    expectedLength: normalizePromptText(prompt).length,
    observedLength: observed.length,
    observedEmpty: observed.length === 0,
  };
  return error;
}

async function readCompletionSnapshot(page, { includeText } = {}) {
  const initialUrl = page.url();
  const stopButton = page.getByRole("button", { name: /^(Stop generating|Stop response)$/i }).first();
  const generating = await stopButton.isVisible();
  const assistantMessage = await readVisibleAssistantMessage(page, {
    includeText: includeText ?? !generating,
  });
  const conversationTurnState = await readVisibleConversationTurnState(page);
  const assistantUrl = page.url();
  const responseAction = page.getByRole("button", { name: /^(Regenerate response|Rate response|Feedback)$/i }).last();
  const composer = page.getByRole("textbox", { name: "Ask ChatGPT" }).first();
  const currentUrl = page.url();
  let responseCompleteVisible = false;
  if (typeof page.getByText === "function") {
    try {
      responseCompleteVisible = await page.getByText("Response complete", { exact: true }).first().isVisible();
    } catch {
      responseCompleteVisible = false;
    }
  }

  let responseActionsReady = false;
  let assistantTurnScopeAvailable = false;
  try {
    const assistantTurns = page.locator(ASSISTANT_TURN_SELECTOR);
    const assistantTurnCount = await assistantTurns.count();
    if (assistantTurnCount > 0) {
      const currentAssistantTurn = assistantTurns.nth(assistantTurnCount - 1);
      const scopedResponseAction = currentAssistantTurn.getByRole("button", { name: /^(Regenerate response|Rate response|Feedback)$/i }).last();
      assistantTurnScopeAvailable = true;
      responseActionsReady = await scopedResponseAction.isVisible();
      if (!responseActionsReady) {
        responseActionsReady = await currentAssistantTurn.getByText("Response complete", { exact: true }).first().isVisible();
      }
    }
  } catch {
    responseActionsReady = false;
  }
  if (!responseActionsReady) responseActionsReady = responseCompleteVisible;
  if (!assistantTurnScopeAvailable && !responseActionsReady) responseActionsReady = await responseAction.isVisible() || responseCompleteVisible;

  const interrupted = await readVisibleInterruption(page);
  const finalUrl = page.url();
  const routeStable = initialUrl === assistantUrl && assistantUrl === currentUrl && currentUrl === finalUrl;
  return {
    ...(routeStable ? conversationTurnState || {} : {}),
    ...(routeStable ? assistantMessage : { assistantMessageId: null, assistantText: "", assistantTurnCount: 0 }),
    userTurnCount: routeStable ? conversationTurnState?.userTurnCount ?? null : null,
    latestAssistantFollowsLatestUser: routeStable
      && conversationTurnState?.latestAssistantFollowsLatestUser === true,
    composerReady: routeStable && await composer.isVisible() && !generating,
    conversationId: routeStable ? extractConversationIdentity(finalUrl) : null,
    currentUrl: finalUrl,
    generating: routeStable && generating,
    interrupted: routeStable && interrupted,
    responseActionsReady: routeStable && responseActionsReady,
    routeStable,
  };
}

export async function captureReviewResponse(page, {
  intervalMs = PROFILE_REOPEN_INTERVAL_MS,
  captureDueAt = null,
  conversationUrl = null,
  freshConversation = false,
  submittedPrompt = null,
  submittedUserTurnId = null,
  reopenPage,
  captureLock,
  onSnapshot,
  signal,
} = {}) {
  if (!page) throw new Error("page is required for response capture");
  if (!Number.isFinite(intervalMs) || intervalMs < 0) throw new Error("intervalMs must be a non-negative number");

  let persistedConversationUrl = conversationUrl;
  let persistedConversationId = extractConversationIdentity(conversationUrl);
  const captureStartConversationId = extractConversationIdentity(readPageUrl(page));
  const submissionEvidenceAvailable = Boolean(
    submittedUserTurnId || (submittedPrompt && normalizePromptForTurnComparison(submittedPrompt)),
  );
  const interruptCapture = async () => {
    const interruptedSnapshot = await readCompletionSnapshot(page, { includeText: true });
    const expectedConversationId = persistedConversationId
      || extractConversationIdentity(conversationUrl || "")
      || extractConversationIdentity(readPageUrl(page));
    const visibleAssistant = Boolean(interruptedSnapshot.assistantText?.trim());
    const conversationMatches = interruptedSnapshot.routeStable !== false
      && Boolean(expectedConversationId)
      && Boolean(interruptedSnapshot.conversationId)
      && interruptedSnapshot.conversationId === expectedConversationId;
    const submittedTurnMatches = freshConversation || !submissionEvidenceAvailable
      || await hasSubmittedTurnAssociation(page, submittedPrompt, submittedUserTurnId);
    const responseTurnObserved = conversationMatches
      && submittedTurnMatches
      && visibleAssistant;
    const response = responseTurnObserved ? interruptedSnapshot.assistantText : "";
    const snapshot = {
      ...interruptedSnapshot,
      assistantText: interruptedSnapshot.assistantText,
      conversationMatches,
      assistantTextObserved: conversationMatches && interruptedSnapshot.assistantTurnCount > 0,
      checkpointAccepted: responseTurnObserved,
      response,
      responseTurnObserved,
    };
    if (onSnapshot) await onSnapshot(snapshot);
    const error = new Error("Response capture interrupted by termination signal");
    error.code = "REVIEW_INTERRUPTED";
    error.interruptionSnapshot = snapshot;
    throw error;
  };
  try {
    const remainingDelayMs = captureDueAt === null
      ? intervalMs
      : Math.max(0, captureDueAt - Date.now());
    await waitForCaptureDelay(remainingDelayMs, signal, async () => {
      const candidateUrl = readPageUrl(page);
      const candidateId = extractConversationIdentity(candidateUrl);
      const persistedIdentityIsCanonical = persistedConversationId
        && !isSyntheticConversationId(persistedConversationId);
      if (!candidateId || isSyntheticConversationId(candidateId) || persistedIdentityIsCanonical) return;
      if (!freshConversation && (!submissionEvidenceAvailable || !await hasSubmittedTurnAssociation(
         page,
         submittedPrompt,
         submittedUserTurnId,
         { requireAssistantAssociation: false },
      ))) return;
      const verifiedUrl = readPageUrl(page);
      const verifiedId = extractConversationIdentity(verifiedUrl);
      if (verifiedId !== candidateId || !matchesConversationUrl(verifiedUrl, candidateUrl)) return;
      persistedConversationUrl = verifiedUrl;
      persistedConversationId = verifiedId;
      if (onSnapshot) {
        await onSnapshot({
          assistantMessageId: null,
          assistantText: "",
          assistantTurnCount: 0,
          conversationId: verifiedId,
          currentUrl: verifiedUrl,
          response: "",
          responseTurnObserved: false,
          stableSampleCount: 0,
          checkpointAccepted: true,
        });
      }
    });
  } catch (error) {
    if (signal?.aborted) return interruptCapture();
    throw error;
  }
  if (signal?.aborted) return interruptCapture();

  const capture = async () => {
    let captureConversationUrl = persistedConversationUrl;
    let captureConversationId = persistedConversationId;
    const visibleCurrentUrl = readPageUrl(page);
    const currentConversationId = extractConversationIdentity(visibleCurrentUrl);
    const unresolvedCaptureIdentity = !captureConversationId || isSyntheticConversationId(captureConversationId);
    const canonicalCurrentRoute = currentConversationId && !isSyntheticConversationId(currentConversationId);
    const changedCanonicalRoute = canonicalCurrentRoute
      && !unresolvedCaptureIdentity
      && currentConversationId !== captureConversationId;
    const routeChangedAfterCaptureStarted = captureStartConversationId
      && captureConversationId
      && captureStartConversationId === captureConversationId
      && currentConversationId !== captureStartConversationId;
    let verifiedCurrentUrl = visibleCurrentUrl;
    let currentRouteMatchesSubmission = false;
    if (canonicalCurrentRoute
      && (unresolvedCaptureIdentity || changedCanonicalRoute && !routeChangedAfterCaptureStarted && !freshConversation)
      && (freshConversation || submissionEvidenceAvailable)) {
       const submittedTurnMatches = freshConversation || await hasSubmittedTurnAssociation(
         page,
         submittedPrompt,
         submittedUserTurnId,
         { requireAssistantAssociation: false },
       );
      verifiedCurrentUrl = readPageUrl(page);
      const verifiedConversationId = extractConversationIdentity(verifiedCurrentUrl);
      currentRouteMatchesSubmission = submittedTurnMatches
        && verifiedConversationId === currentConversationId;
    }
    if (canonicalCurrentRoute && (
      !unresolvedCaptureIdentity && (!changedCanonicalRoute || currentRouteMatchesSubmission)
      || unresolvedCaptureIdentity && currentRouteMatchesSubmission
    )) {
      captureConversationUrl = verifiedCurrentUrl;
      captureConversationId = currentConversationId;
    } else if (unresolvedCaptureIdentity) {
      const snapshot = {
        assistantMessageId: null,
        assistantText: "",
        assistantTurnCount: 0,
        conversationId: currentConversationId,
        currentUrl: visibleCurrentUrl,
        conversationMatches: false,
        assistantTextObserved: false,
        response: "",
        responseTurnObserved: false,
        stableSampleCount: 0,
        checkpointAccepted: false,
        failureReason: "Canonical conversation URL required for capture",
      };
      if (onSnapshot) await onSnapshot(snapshot);
      return { ...snapshot, status: "incomplete", page };
    }

    let capturePage = page;
    const knownCrossConversationTransition = captureStartConversationId
      && !isSyntheticConversationId(captureStartConversationId)
      && captureConversationId
      && !isSyntheticConversationId(captureConversationId)
      && captureStartConversationId !== captureConversationId;
    let capturePageClosed = false;
    try {
      capturePageClosed = page.isClosed?.() === true;
    } catch {
      capturePageClosed = true;
    }
    const navigationRequired = capturePageClosed
      || knownCrossConversationTransition
      || !matchesConversationUrl(readPageUrl(page), captureConversationUrl);
    const navigationDeadlineAt = Date.now() + CAPTURE_PAGE_READY_TIMEOUT_MS;
    if (navigationRequired && reopenPage && captureConversationId && !isSyntheticConversationId(captureConversationId)) {
      const reopened = await reopenPage({ conversationUrl: captureConversationUrl, page, deadlineAt: navigationDeadlineAt });
      capturePage = reopened?.page || reopened;
      if (navigationRequired && reopened?.navigationCompleted !== true) {
        const error = new Error("Capture unavailable: navigation to the expected conversation did not complete");
        error.code = "CAPTURE_NAVIGATION_UNAVAILABLE";
        throw error;
      }
    } else if (navigationRequired && captureConversationId && !isSyntheticConversationId(captureConversationId)) {
      const navigationCompleted = await navigateToConversation(page, captureConversationUrl, {
        timeoutMs: Math.max(1, navigationDeadlineAt - Date.now()),
      });
      if (!navigationCompleted) {
        const error = new Error("Capture unavailable: navigation to the expected conversation did not complete");
        error.code = "CAPTURE_NAVIGATION_UNAVAILABLE";
        throw error;
      }
    }

    const extractionDeadlineAt = Date.now() + CAPTURE_PAGE_READY_TIMEOUT_MS;
    const assistant = await waitForCapturePageReady(capturePage, captureConversationUrl, {
      submittedPrompt: freshConversation ? null : submittedPrompt,
      submittedUserTurnId: freshConversation ? null : submittedUserTurnId,
      deadlineAt: extractionDeadlineAt,
      signal,
    });
    const currentUrl = readPageUrl(capturePage);
    const conversationMatches = assistant.conversationMatches !== false
      && matchesConversationUrl(currentUrl, captureConversationUrl);
    const visibleAssistant = Boolean(assistant.assistantText?.trim());
    const responseTurnObserved = conversationMatches
      && assistant.responseTurnObserved !== false
      && visibleAssistant;
    const response = responseTurnObserved ? assistant.assistantText : "";
    const checkpointAccepted = responseTurnObserved;
    const snapshot = {
      assistantMessageId: conversationMatches ? assistant.assistantMessageId : null,
      assistantText: assistant.assistantText,
      assistantTurnCount: conversationMatches ? assistant.assistantTurnCount : 0,
      conversationId: extractConversationIdentity(currentUrl),
      currentUrl,
      conversationMatches,
      assistantTextObserved: conversationMatches && assistant.assistantTextObserved === true,
      response,
      responseTurnObserved,
      stableSampleCount: assistant.stableSampleCount || 0,
      checkpointAccepted,
    };
    if (onSnapshot) await onSnapshot(snapshot);
    return {
      ...snapshot,
      status: checkpointAccepted ? "captured" : "incomplete",
      ...(checkpointAccepted ? {} : {
        failureReason: !conversationMatches
          ? "Captured conversation identity did not match expected conversation"
          : !visibleAssistant
            ? "No visible assistant response was available"
            : "Submitted response turn could not be associated",
      }),
      page: capturePage,
    };
  };

  return captureLock ? captureLock(capture) : capture();
}

export function evaluateReviewCompletion({
  assistantMessageId,
  assistantText,
  assistantTurnCount,
  baselineAssistantTurnCount,
  composerReady,
  conversationId,
  expectedConversationId = null,
  generationObserved,
  generating,
  interrupted,
  responseActionsReady,
  stableSampleCount,
  submittedTurnObserved = true,
  allowStableTextFallback = false,
}) {
  return !generating
    && !interrupted
    && Boolean(conversationId)
    && (!expectedConversationId || conversationId === expectedConversationId)
    && Boolean(assistantMessageId)
    && assistantTurnCount > baselineAssistantTurnCount
    && Boolean(assistantText.trim())
    && (responseActionsReady && stableSampleCount >= 1 && (generationObserved || assistantTurnCount > baselineAssistantTurnCount)
      || allowStableTextFallback && composerReady && stableSampleCount >= 2)
    && submittedTurnObserved;
}

export function isResponseContentReady(response) {
  const text = typeof response === "string" ? response.trim() : "";
  if (!text) return false;
  const normalized = text.replace(/[\u2019\u2018]/g, "'");
  const planningLanguage = /\b(?:i|we)(?:\s+(?:will|shall|am going to|are going to)|\s*'ll)\s+(?:read|inspect|review|trace|report|focus|keep|return|narrow|verify|check|assess)\b|\b(?:i|we)(?:\s+am|\s*'m|\s+are)\s+(?:(?:currently|now)\s+)?(?:reading|inspecting|reviewing|tracing|narrowing|focusing|checking|looking)\b|\b(?:first pass|narrowing the review)\b/i.test(normalized);
  const severityFinding = /^\s*(?:[-*]\s*)?(?:critical|high|medium|low)\s*(?:[-:;\u2014])\s*(?!\b(?:i|we)\s+(?:(?:will|'ll|am|are)|(?:still\s+)?need\s+to)\b|\b(?:pending|tentative|provisional|to be confirmed|not yet)\b)\S/i.test(normalized);
  const concreteOutcome = /(?:\b(?:review complete|no (?:actionable )?(?:findings|issues|problems|defects|vulnerabilities|concerns)|approved|changes requested|findings?\s*:|root cause\s*:|impact\s*:|recommendations?\s*:|identified\s+(?:a|an|the)\s+(?:bug|issue|risk|defect)|(?:found|identified|detected|observed)\s+(?:(?:\d+|one|two|three|several|multiple)\s+)?(?:actionable\s+)?(?:findings?|issues?|problems?|defects?|risks?|concerns?))\b|\[P[0-3]\]\s+\S)/i.test(normalized) || severityFinding;
  const planningOnly = planningLanguage && !concreteOutcome;
  return !planningOnly && concreteOutcome;
}

export async function submitPrompt(page, composer, prompt, {
  beforeSubmit,
  afterDispatchAttempt,
  signal,
} = {}) {
  throwIfAborted(signal);
  const baselineUserTurnCount = await readVisibleUserTurnCount(page);
  const baselineConversationId = extractConversationIdentity(readPageUrl(page));
  await composer.fill(prompt, { timeout: UI_ACTION_TIMEOUT_MS });
  if (!(await readComposerText(composer)).trim()) throw await createEmptyComposerError(composer, prompt);

  const sendButton = page.getByRole("button", { name: /^(Send|Send message|Submit)$/i }).first();
  throwIfAborted(signal);
  let dispatchState = "not_dispatched";
  let dispatchAt = null;
  try {
    if (!(await readComposerText(composer)).trim()) throw await createEmptyComposerError(composer, prompt);
    if (beforeSubmit) await beforeSubmit();
    throwIfAborted(signal);
    dispatchState = "possibly_dispatched";
    dispatchAt = Date.now();
    await sendButton.click({ timeout: UI_ACTION_TIMEOUT_MS });
    await afterDispatchAttempt?.();
  } catch (error) {
    error.submissionAttempted = dispatchState !== "not_dispatched";
    error.dispatchState = dispatchState;
    error.dispatchAt = dispatchAt;
    throw error;
  }

  let submissionAcknowledged = false;
  const acknowledgementDeadline = Date.now() + SUBMISSION_ACK_TIMEOUT_MS;
  while (Date.now() < acknowledgementDeadline) {
    try {
      submissionAcknowledged = await hasStructuralSubmissionAcknowledgement(
        page,
        composer,
        baselineUserTurnCount,
        baselineConversationId,
      );
      if (submissionAcknowledged || typeof page.waitForTimeout !== "function") break;
      await page.waitForTimeout(Math.min(SUBMISSION_ACK_POLL_MS, acknowledgementDeadline - Date.now()));
    } catch {
      // Dispatch already happened; acknowledgement observation is best effort.
      break;
    }
  }

  let currentUrl = readPageUrl(page);
  const routeDeadline = Date.now() + SUBMITTED_TURN_ID_TIMEOUT_MS;
  try {
    while (!extractConversationIdentity(currentUrl) && Date.now() <= routeDeadline) {
      if (typeof page.waitForTimeout !== "function") break;
      await page.waitForTimeout(Math.min(SUBMISSION_ACK_POLL_MS, routeDeadline - Date.now()));
      currentUrl = readPageUrl(page, currentUrl);
    }
  } catch {
    // The dispatch was already acknowledged; SPA navigation failures must not downgrade it.
    currentUrl = readPageUrl(page, currentUrl);
  }
  return {
    currentUrl,
    dispatchAt,
    conversationId: extractConversationIdentity(currentUrl),
    submissionConversationId: extractConversationIdentity(currentUrl),
    dispatchState: submissionAcknowledged ? "acknowledged" : "possibly_dispatched",
    submission: submissionAcknowledged ? "acknowledged" : "ambiguous",
  };
}

async function prepareReviewPrompt(page, { model, effort, onModelVerified, composer }) {
  composer ||= await openChatGPT(page);
  try {
    const verified = await selectReviewModel(page, { model, effort });
    await onModelVerified?.(verified);
  } catch (error) {
    throw withFailureScope(error, "review");
  }
  await closeModelMenu(page);
  return { composer, effort, model };
}

/**
 * Navigate an existing authenticated ChatGPT page, select the requested
 * review model and effort, fill the prompt, and submit it exactly once.
 *
 * The caller owns the browser session. This helper never launches a browser,
 * authenticates, retries, or reruns a review request.
 */
export async function waitForReviewCompletion(page, {
  baseline,
  timeoutMs = COMPLETION_TIMEOUT_MS,
  initialTimeoutMs = null,
  completionTimeoutMs = timeoutMs,
  deadlineAt = null,
  onSnapshot,
  acceptSnapshot = () => true,
  signal,
} = {}) {
  if (!baseline) throw new Error("baseline is required for completion observation");

  const configuredInitialDeadline = Date.now() + (initialTimeoutMs ?? timeoutMs);
  const initialDeadline = Number.isFinite(deadlineAt)
    ? Math.min(deadlineAt, configuredInitialDeadline)
    : configuredInitialDeadline;
  let deadline = initialDeadline;
  let ambiguityActive = initialTimeoutMs !== null && initialTimeoutMs !== undefined;
  let backoffMs = COMPLETION_INITIAL_BACKOFF_MS;
  let previousText = "";
  let previousAssistantTurnCount = null;
  let generationObserved = false;
  let stableSampleCount = 0;
  let snapshot;
  let baselineAssistantTurnCount = baseline.assistantTurnCount;
  let expectedConversationId = baseline.conversationId || null;
  let responseConversationId = null;
  let submittedUserTurnId = baseline.submittedUserTurnId || null;
  let submittedTurnAnchorObserved = false;
  let submittedTurnAnchorConversationId = null;
  let conversationTransitionDeadline = null;
  let handoffConversationId = null;
  let handoffAssistantText = null;
  let handoffResponseProgressed = false;
  const submissionConversationId = baseline.submissionConversationId || null;
  const syntheticSubmissionRoute = submissionConversationId?.startsWith("local-chatgpt:") === true;
  const submissionAcknowledged = baseline.submission === "acknowledged"
    || baseline.dispatchState === "acknowledged";

  while (Date.now() <= deadline) {
    if (signal?.aborted) {
      const interruptedSnapshot = await readCompletionSnapshot(page, { includeText: true });
      const submittedTurnObserved = await hasSubmittedTurnAssociation(
        page,
        baseline.submittedPrompt,
        submittedUserTurnId,
        { allowUnavailableState: true },
      );
      const responseTurnObserved = (interruptedSnapshot.generating
        || interruptedSnapshot.assistantTurnCount > baselineAssistantTurnCount
        || Boolean(interruptedSnapshot.assistantMessageId && interruptedSnapshot.assistantMessageId !== baseline.assistantMessageId))
        && submittedTurnObserved;
      const checkpointAccepted = interruptedSnapshot.routeStable !== false
        && submittedTurnObserved
        && Boolean(expectedConversationId)
        && Boolean(interruptedSnapshot.conversationId)
        && interruptedSnapshot.conversationId === expectedConversationId;
      const snapshot = { ...interruptedSnapshot, checkpointAccepted, responseTurnObserved };
      if (onSnapshot) await onSnapshot(snapshot);
      const error = new Error("Review completion observation interrupted by termination signal");
      error.code = "REVIEW_INTERRUPTED";
      error.reviewBaseline = baseline;
      error.interruptionSnapshot = snapshot;
      throw error;
    }
    if (await readVisibleInterruption(page)) {
      const interruptedSnapshot = await readCompletionSnapshot(page, { includeText: true });
      const submittedTurnObserved = await hasSubmittedTurnAssociation(
        page,
        baseline.submittedPrompt,
        submittedUserTurnId,
        { allowUnavailableState: true },
      );
      const responseTurnObserved = (interruptedSnapshot.generating
        || interruptedSnapshot.assistantTurnCount > baselineAssistantTurnCount
        || Boolean(interruptedSnapshot.assistantMessageId && interruptedSnapshot.assistantMessageId !== baseline.assistantMessageId))
        && submittedTurnObserved;
      const conversationMatches = Boolean(expectedConversationId)
        && Boolean(interruptedSnapshot.conversationId)
        && interruptedSnapshot.conversationId === expectedConversationId;
      if (submittedTurnObserved && conversationMatches) {
        if (onSnapshot) await onSnapshot({ ...interruptedSnapshot, responseTurnObserved });
      }
      return {
        ...interruptedSnapshot,
        response: interruptedSnapshot.assistantText,
        responseTurnObserved,
        status: "interrupted",
        checkpointAccepted: submittedTurnObserved && conversationMatches,
        failureReason: "visible response interruption",
      };
    }

    snapshot = await readCompletionSnapshot(page, { includeText: generationObserved || undefined });
    if (snapshot.routeStable === false) {
      if (onSnapshot) await onSnapshot({ ...snapshot, checkpointAccepted: false, responseTurnObserved: false });
      await page.waitForTimeout(backoffMs);
      backoffMs = Math.min(backoffMs * 2, COMPLETION_MAX_BACKOFF_MS);
      continue;
    }
    const conversationChanged = !responseConversationId
      && expectedConversationId
      && snapshot.conversationId
      && snapshot.conversationId !== expectedConversationId;
    if (conversationChanged) {
      if (handoffConversationId !== snapshot.conversationId) {
        handoffConversationId = snapshot.conversationId;
        handoffAssistantText = snapshot.assistantText;
        handoffResponseProgressed = snapshot.generating;
      } else if (snapshot.generating || snapshot.assistantText !== handoffAssistantText) {
        handoffResponseProgressed = true;
      }
    }
    if (conversationChanged && conversationTransitionDeadline === null) {
      conversationTransitionDeadline = Date.now() + Math.min(COMPOSER_READINESS_TIMEOUT_MS, timeoutMs);
    }
    if (!submittedUserTurnId && baseline.submittedPrompt) {
      submittedUserTurnId = await readSubmittedUserTurnId(page, baseline.submittedPrompt, { timeoutMs: 0 });
    }
    const submittedTurnEvidenceObserved = await hasSubmittedUserTurn(page, baseline.submittedPrompt, submittedUserTurnId);
    const submittedTurnAssociationObserved = matchesSubmittedTurnAssociation(
      snapshot,
      baseline.submittedPrompt,
      submittedUserTurnId,
      { allowUnavailableState: true },
    );
    let submittedTurnObserved = ((submittedTurnAnchorObserved
      && (!snapshot.conversationId || snapshot.conversationId === submittedTurnAnchorConversationId))
      || submittedTurnEvidenceObserved)
      && submittedTurnAssociationObserved;
    if (submittedTurnObserved) {
      submittedTurnAnchorObserved = true;
      submittedTurnAnchorConversationId = snapshot.conversationId || submittedTurnAnchorConversationId;
    }
    const acknowledgedSubmissionAssistantTurn = submissionAcknowledged
      && baselineAssistantTurnCount === 0
      && submissionConversationId
      && snapshot.conversationId === submissionConversationId
      && snapshot.assistantTurnCount > baselineAssistantTurnCount
      && Boolean(snapshot.assistantMessageId && snapshot.assistantMessageId !== baseline.assistantMessageId)
      && submittedTurnAssociationObserved;
    if (acknowledgedSubmissionAssistantTurn) {
      submittedTurnObserved = true;
      submittedTurnAnchorObserved = true;
    }
    if (responseConversationId && snapshot.conversationId && snapshot.conversationId !== responseConversationId) {
      if (onSnapshot) await onSnapshot({ ...snapshot, checkpointAccepted: false, responseTurnObserved: false });
      return {
        ...snapshot,
        response: snapshot.assistantText,
        status: "incomplete",
        checkpointAccepted: false,
        failureReason: "conversation identity changed after response evidence was bound",
      };
    }
    if (conversationChanged) {
      const transitionFreshnessObserved = syntheticSubmissionRoute && handoffResponseProgressed;
      const newAssistantTurnObserved = transitionFreshnessObserved
        || Boolean(snapshot.assistantMessageId && snapshot.assistantMessageId !== baseline.assistantMessageId);
      const durableTurnAnchorObserved = Boolean(submittedUserTurnId)
        || acknowledgedSubmissionAssistantTurn
        || syntheticSubmissionRoute && submittedTurnObserved
        || transitionFreshnessObserved;
      const newConversationAnchorObserved = newAssistantTurnObserved
        && durableTurnAnchorObserved;
      if (transitionFreshnessObserved) {
        submittedTurnObserved = true;
        submittedTurnAnchorObserved = true;
        submittedTurnAnchorConversationId = snapshot.conversationId;
      }
      if (!newConversationAnchorObserved) {
        if (submissionAcknowledged && baselineAssistantTurnCount === 0) {
          await page.waitForTimeout(backoffMs);
          backoffMs = Math.min(backoffMs * 2, COMPLETION_MAX_BACKOFF_MS);
          continue;
        }
        if (conversationTransitionDeadline !== null && Date.now() <= conversationTransitionDeadline) {
          await page.waitForTimeout(backoffMs);
          backoffMs = Math.min(backoffMs * 2, COMPLETION_MAX_BACKOFF_MS);
          continue;
        }
        return {
          ...snapshot,
          response: snapshot.assistantText,
          status: "incomplete",
          checkpointAccepted: false,
          failureReason: "conversation identity changed before submitted user turn identity was bound",
        };
      }
      expectedConversationId = snapshot.conversationId;
      const newAssistantTurn = transitionFreshnessObserved
        || (snapshot.assistantMessageId && snapshot.assistantMessageId !== baseline.assistantMessageId);
      baselineAssistantTurnCount = snapshot.generating || newAssistantTurn
        ? Math.max(0, snapshot.assistantTurnCount - 1)
        : snapshot.assistantTurnCount;
    }
    if (!expectedConversationId && snapshot.conversationId) expectedConversationId = snapshot.conversationId;
    generationObserved ||= snapshot.generating;
    const responseTurnObserved = snapshot.generating
      || snapshot.assistantTurnCount > baselineAssistantTurnCount
      || (conversationChanged && (handoffResponseProgressed
        || Boolean(snapshot.assistantMessageId && snapshot.assistantMessageId !== baseline.assistantMessageId)));
    const responseEvidenceObserved = responseTurnObserved
      || snapshot.responseActionsReady;
    if (onSnapshot) {
      await onSnapshot({
        ...snapshot,
        checkpointAccepted: submittedTurnObserved
          && (!expectedConversationId || snapshot.conversationId === expectedConversationId),
        responseTurnObserved,
      });
    }
    if (!responseConversationId && responseTurnObserved && snapshot.conversationId && submittedTurnObserved) {
      responseConversationId = snapshot.conversationId;
      expectedConversationId = responseConversationId;
    }
    if (ambiguityActive && responseEvidenceObserved) {
      const promotedDeadline = Date.now() + completionTimeoutMs;
      deadline = Number.isFinite(deadlineAt)
        ? Math.min(deadlineAt, promotedDeadline)
        : promotedDeadline;
      ambiguityActive = false;
    }
    const sameAssistantTurn = previousAssistantTurnCount === null
      || snapshot.assistantTurnCount === previousAssistantTurnCount;
    if (snapshot.assistantText === previousText
      && (sameAssistantTurn || snapshot.responseActionsReady)
      && snapshot.assistantText) {
      stableSampleCount += 1;
    } else {
      stableSampleCount = 0;
      previousText = snapshot.assistantText;
    }
    previousAssistantTurnCount = snapshot.assistantTurnCount;

    const completionReady = evaluateReviewCompletion({
      ...snapshot,
      baselineAssistantTurnCount,
      expectedConversationId,
      generationObserved,
      stableSampleCount,
      submittedTurnObserved,
      allowStableTextFallback: true,
    });
    if (completionReady) {
      let contentAccepted = false;
      try {
        contentAccepted = await acceptSnapshot(snapshot);
      } catch {
        contentAccepted = false;
      }
      return {
        ...snapshot,
        assistantTurnIndex: snapshot.assistantTurnCount - 1,
        response: snapshot.assistantText,
        status: "confirmed",
        checkpointAccepted: true,
        responseTurnObserved: true,
        contentEvidenceUnconfirmed: !contentAccepted,
      };
    }

    await page.waitForTimeout(backoffMs);
    backoffMs = Math.min(backoffMs * 2, COMPLETION_MAX_BACKOFF_MS);
  }

  const finalSnapshot = await readCompletionSnapshot(page, { includeText: true });
  const finalSubmittedTurnObserved = (submittedTurnAnchorObserved
    && (!finalSnapshot.conversationId || finalSnapshot.conversationId === submittedTurnAnchorConversationId))
    || await hasSubmittedUserTurn(page, baseline.submittedPrompt, submittedUserTurnId);
  const finalResponseTurnObserved = finalSnapshot.routeStable !== false && (finalSnapshot.generating
    || finalSnapshot.assistantTurnCount > baselineAssistantTurnCount
    || Boolean(finalSnapshot.assistantMessageId && finalSnapshot.assistantMessageId !== baseline.assistantMessageId));
  const finalCheckpointAccepted = finalSnapshot.routeStable !== false
    && (!expectedConversationId || finalSnapshot.conversationId === expectedConversationId)
    && finalSubmittedTurnObserved;
  if (onSnapshot && finalCheckpointAccepted) {
    await onSnapshot({ ...finalSnapshot, checkpointAccepted: true, responseTurnObserved: finalResponseTurnObserved });
  }
  return {
    ...finalSnapshot,
    response: finalSnapshot.assistantText,
    responseTurnObserved: finalResponseTurnObserved,
    status: "incomplete",
    checkpointAccepted: finalCheckpointAccepted,
    failureReason: "bounded completion timeout or ambiguous response association",
  };
}

export async function waitForExistingReviewCompletion(page, {
  conversationUrl,
  timeoutMs = COMPLETION_TIMEOUT_MS,
  onSnapshot,
  signal,
} = {}) {
  const expectedConversationUrl = normalizeExistingConversationUrl(conversationUrl);
  const expectedConversationId = extractConversationIdentity(expectedConversationUrl);
  const deadline = Date.now() + timeoutMs;
  let previousText = "";
  let previousMessageId = null;
  let stableSampleCount = 0;
  let snapshot;
  let routeTransitionDeadline = null;

  while (Date.now() <= deadline) {
    if (signal?.aborted) {
      const interruptedSnapshot = await readCompletionSnapshot(page, { includeText: true });
      const responseTurnObserved = interruptedSnapshot.latestAssistantFollowsLatestUser === true;
      const checkpointAccepted = interruptedSnapshot.routeStable !== false
        && interruptedSnapshot.conversationId === expectedConversationId
        && responseTurnObserved;
      const snapshot = { ...interruptedSnapshot, checkpointAccepted, responseTurnObserved };
      if (onSnapshot) await onSnapshot(snapshot);
      const error = new Error("Existing conversation verification interrupted by termination signal");
      error.code = "REVIEW_INTERRUPTED";
      error.interruptionSnapshot = snapshot;
      throw error;
    }
    snapshot = await readCompletionSnapshot(page, { includeText: true });
    if (snapshot.routeStable === false) {
      if (onSnapshot) await onSnapshot({ ...snapshot, checkpointAccepted: false, responseTurnObserved: false });
      await page.waitForTimeout(COMPLETION_INITIAL_BACKOFF_MS);
      continue;
    }
    if (!snapshot.conversationId) {
      routeTransitionDeadline ||= Date.now() + Math.min(COMPOSER_READINESS_TIMEOUT_MS, timeoutMs);
      if (Date.now() <= routeTransitionDeadline) {
        if (onSnapshot) await onSnapshot({ ...snapshot, checkpointAccepted: false, responseTurnObserved: false });
        await page.waitForTimeout(COMPLETION_INITIAL_BACKOFF_MS);
        continue;
      }
      const rejectedSnapshot = { ...snapshot, checkpointAccepted: false, responseTurnObserved: false };
      if (onSnapshot) await onSnapshot(rejectedSnapshot);
      return {
        ...rejectedSnapshot,
        response: snapshot.assistantText,
        status: "incomplete",
        checkpointAccepted: false,
        failureReason: "existing conversation identity unavailable during route transition",
      };
    }
    if (snapshot.conversationId !== expectedConversationId) {
      const rejectedSnapshot = { ...snapshot, checkpointAccepted: false, responseTurnObserved: false };
      if (onSnapshot) await onSnapshot(rejectedSnapshot);
      return {
        ...rejectedSnapshot,
        response: snapshot.assistantText,
        status: "incomplete",
        checkpointAccepted: false,
        failureReason: "existing conversation identity changed during verification",
      };
    }
    routeTransitionDeadline = null;
    if (snapshot.interrupted) {
      const responseTurnObserved = snapshot.latestAssistantFollowsLatestUser === true;
      const interruptedSnapshot = { ...snapshot, checkpointAccepted: responseTurnObserved, responseTurnObserved };
      if (onSnapshot) await onSnapshot(interruptedSnapshot);
      return {
        ...interruptedSnapshot,
        response: snapshot.assistantText,
        status: "interrupted",
        checkpointAccepted: interruptedSnapshot.checkpointAccepted,
        failureReason: "visible response interruption",
      };
    }
    const sameMessage = !snapshot.assistantMessageId
      || !previousMessageId
      || snapshot.assistantMessageId === previousMessageId;
    if (snapshot.assistantText === previousText
      && (sameMessage || snapshot.responseActionsReady)
      && snapshot.assistantText) {
      stableSampleCount += 1;
    } else {
      stableSampleCount = 0;
      previousText = snapshot.assistantText;
    }
    previousMessageId = snapshot.assistantMessageId;

    const responseTurnObserved = snapshot.latestAssistantFollowsLatestUser === true;
    const observedSnapshot = {
      ...snapshot,
      checkpointAccepted: responseTurnObserved,
      responseTurnObserved,
    };
    if (onSnapshot) await onSnapshot(observedSnapshot);
    if (responseTurnObserved && evaluateReviewCompletion({
      ...observedSnapshot,
      assistantTurnCount: 1,
      baselineAssistantTurnCount: 0,
      expectedConversationId,
      stableSampleCount,
      allowStableTextFallback: true,
    })) {
      return {
        ...observedSnapshot,
        assistantTurnIndex: Math.max(0, snapshot.assistantTurnCount - 1),
        response: snapshot.assistantText,
        status: "confirmed",
        checkpointAccepted: true,
        contentEvidenceUnconfirmed: !isResponseContentReady(snapshot.assistantText),
      };
    }
    await page.waitForTimeout(COMPLETION_INITIAL_BACKOFF_MS);
  }

  const finalSnapshot = await readCompletionSnapshot(page, { includeText: true });
  const responseTurnObserved = finalSnapshot.latestAssistantFollowsLatestUser === true;
  const finalCheckpointAccepted = finalSnapshot.conversationId === expectedConversationId && responseTurnObserved;
  if (onSnapshot) await onSnapshot({ ...finalSnapshot, checkpointAccepted: finalCheckpointAccepted, responseTurnObserved });
  return {
    ...finalSnapshot,
    response: finalSnapshot.assistantText,
      responseTurnObserved,
    status: "incomplete",
    checkpointAccepted: finalCheckpointAccepted,
    failureReason: "bounded existing conversation verification timeout",
  };
}

export async function runReviewPrompt(page, { beforeSubmit, afterDispatchAttempt, model, effort, prompt, signal, onModelVerified, dispatchGate, freshConversation = false }) {
  assertPrompt(prompt);
  throwIfAborted(signal);
  const composer = await openChatGPT(page);
  await dispatchGate?.beforePreparation?.();
  await prepareReviewPrompt(page, { model, effort, onModelVerified, composer });
  const baselineAssistant = await readVisibleAssistantMessage(page, { includeText: false });
  const baseline = {
    assistantMessageId: baselineAssistant.assistantMessageId,
    assistantTurnCount: baselineAssistant.assistantTurnCount,
    conversationId: extractConversationIdentity(page.url()),
    conversationUrl: page.url(),
    submittedPrompt: normalizePromptText(prompt),
  };
  let submission;
  try {
    throwIfAborted(signal);
    submission = await submitPrompt(page, composer, prompt, {
      beforeSubmit,
      afterDispatchAttempt,
      signal,
    });
  } catch (error) {
    error.reviewBaseline = { ...baseline, dispatchAt: error.dispatchAt || null };
    error.submissionAttempted = error.submissionAttempted === true;
    error.dispatchState ||= "not_dispatched";
    throw error;
  }

  let submittedUserTurnId = null;
  if (!freshConversation) {
    try {
      submittedUserTurnId = await readSubmittedUserTurnId(page, prompt);
    } catch {
      // Submission is already acknowledged; turn lookup is best effort.
    }
  }
  const latestUrl = readPageUrl(page, submission.currentUrl);
  const latestConversationId = extractConversationIdentity(latestUrl);
  const submittedConversationUrl = submittedUserTurnId
    && latestConversationId
    && !isSyntheticConversationId(latestConversationId)
    ? latestUrl
    : null;

  return {
    ...baseline,
    ...submission,
    ...(submittedConversationUrl ? {
      currentUrl: submittedConversationUrl,
      conversationId: latestConversationId,
      submissionConversationId: latestConversationId,
    } : {}),
    submittedUserTurnId,
    model,
    effort,
    promptSubmitted: true,
  };
}

export async function runReviewPromptInNewTab(context, options = {}) {
  const hasExistingConversationUrl = Object.prototype.hasOwnProperty.call(options, "existingConversationUrl")
    && options.existingConversationUrl !== undefined;
  const existingConversationUrl = hasExistingConversationUrl
    ? normalizeExistingConversationUrl(options.existingConversationUrl)
    : null;
  const ownsPage = !existingConversationUrl || !options.reviewPage;
  const page = existingConversationUrl && options.reviewPage
    ? options.reviewPage
    : await openReviewTab(context, { conversationUrl: existingConversationUrl });
  try {
    if (existingConversationUrl) {
      if (!options.reopenPage && !matchesConversationUrl(readPageUrl(page), existingConversationUrl)) {
        await navigateToConversation(page, existingConversationUrl);
      }
      const completion = await captureReviewResponse(page, {
        intervalMs: options.captureIntervalMs ?? 0,
        conversationUrl: existingConversationUrl,
        reopenPage: options.reopenPage,
        captureLock: options.captureLock,
        onSnapshot: options.onSnapshot,
        signal: options.signal,
      });
      return {
        page,
        ...completion,
        completion,
        model: null,
        effort: null,
        modelVerified: null,
        effortVerified: null,
        promptSubmitted: false,
        readOnlyVerification: true,
        submission: "not_attempted",
        dispatchState: "not_dispatched",
      };
    }
    return { page, ...(await runReviewPrompt(page, { ...options, freshConversation: true })) };
  } catch (error) {
    if (error && typeof error === "object") {
      error.reviewPage = page;
      if (existingConversationUrl && !error.reviewBaseline) {
        const conversationUrl = existingConversationUrl;
        error.reviewBaseline = {
          conversationUrl,
          conversationId: extractConversationIdentity(conversationUrl),
          assistantMessageId: null,
          assistantTurnCount: 0,
        };
      }
      if (!error.visibleEvidence) error.visibleEvidence = await captureVisibleEvidence(page).catch(() => null);
    }
    if (!error?.reviewBaseline && ownsPage) await page.close().catch(() => {});
    throw withFailureScope(error, "review");
  }
}
