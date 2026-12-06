/**
 * Zero-dependency Repo Analyst API client (Node >= 20 built-in fetch).
 * Implements the canonical 3-step RapidAPI Hub flow:
 *   1. POST /v1/reports
 *   2. GET  /v1/reports/{id}/wait?timeout=170 (looping safely until terminal)
 *   3. GET  /v1/reports/{id}/result (single-fire billing, JSON + Markdown + email)
 */

export const DEFAULT_RAPIDAPI_HOST = "repo-analyst1.p.rapidapi.com";
const SEVERITY_ORDER = Object.freeze({
  NONE: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
});

export function redactDownloadUrl(url) {
  if (typeof url !== "string" || !url) return null;
  return url.replace(/\/downloads\/[0-9a-fA-F]{16,}/g, "/downloads/[REDACTED]");
}

function parseRetryAfterSeconds(headers, fallback = 15) {
  const raw = headers?.get?.("retry-after");
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 120) : fallback;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeSeverityThreshold(raw) {
  const up = String(raw ?? "NONE").trim().toUpperCase();
  if (!(up in SEVERITY_ORDER)) {
    throw new Error(`Invalid severity threshold '${raw}'. Use NONE, LOW, MEDIUM, HIGH, or CRITICAL.`);
  }
  return up;
}

/**
 * Checks whether any finding meets or exceeds `threshold`.
 * By default evaluates actionable Production & CI findings (`production`, `ci_config`),
 * matching Repo Analyst's Top Findings scope priority.
 */
export function evaluateSeverityGate(report, threshold = "NONE", { includeAllScopes = false } = {}) {
  const norm = normalizeSeverityThreshold(threshold);
  if (norm === "NONE") {
    return { passed: true, threshold: norm, matches: [] };
  }
  const minRank = SEVERITY_ORDER[norm];
  const findings = Array.isArray(report?.domainFindings) && report.domainFindings.length > 0
    ? report.domainFindings
    : (Array.isArray(report?.topFindings) ? report.topFindings : []);

  const matches = findings.filter((f) => {
    if (!f || typeof f !== "object") return false;
    const scope = String(f.scope || "production").toLowerCase();
    if (!includeAllScopes && scope !== "production" && scope !== "ci_config") {
      return false;
    }
    const sev = String(f.severity || "").toUpperCase();
    return (SEVERITY_ORDER[sev] || 0) >= minRank;
  });

  return { passed: matches.length === 0, threshold: norm, matches };
}

/**
 * Renders a concise GitHub-flavored Markdown Executive Summary block suitable
 * for terminal previews, PR comments, or `$GITHUB_STEP_SUMMARY`.
 */
export function formatExecutiveSummaryMarkdown(result) {
  const report = result?.report || {};
  const top = Array.isArray(report.topFindings) ? report.topFindings : [];
  const totalFindings = Array.isArray(report.domainFindings) ? report.domainFindings.length : top.length;
  const score = report.score ?? "?";
  const verdict = report.verdict ?? "UNKNOWN";
  const commit = report.metadata?.commit ? String(report.metadata.commit).slice(0, 12) : "HEAD";

  const lines = [
    `## Repo Analyst Audit — ${score}/100 (${verdict})`,
    "",
    `- **Job ID:** \`${result?.job_id || "unknown"}\``,
    `- **Commit:** \`${commit}\``,
    `- **Findings:** ${top.length} Top Priority (Production & CI) / ${totalFindings} Total Verified`,
    `- **Email Delivery:** \`${result?.email_status ?? "n/a"}\``,
  ];
  if (result?.download?.url) {
    lines.push(`- **Download Link (password = \`job_id\`):** \`${redactDownloadUrl(result.download.url)}\``);
  }
  lines.push("");

  if (top.length > 0) {
    lines.push("### Top Priority Findings (Production & CI)", "");
    lines.push("| Severity | Category | Location | Finding |");
    lines.push("| :--- | :--- | :--- | :--- |");
    const cell = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
    for (const f of top) {
      const range = f.startLine != null && f.endLine != null ? `:${f.startLine}-${f.endLine}` : "";
      lines.push(`| **${cell(f.severity)}** | ${cell(f.category)} | \`${cell(f.path)}${range}\` | ${cell(f.title)} |`);
    }
  } else {
    lines.push("No high-priority Production or CI findings reported.");
  }

  lines.push("");
  return lines.join("\n");
}

/**
 * Executes a full Repo Analyst audit (`POST -> /wait?timeout=170 -> /result`).
 */
export async function runRepoAudit(options) {
  const {
    repositoryUrl,
    email,
    rapidApiKey,
    rapidApiHost = DEFAULT_RAPIDAPI_HOST,
    baseUrl = `https://${rapidApiHost}`,
    commit = "HEAD",
    analysisType = "1",
    waitTimeoutSeconds = 170,
    maxTotalWaitMs = 25 * 60 * 1000,
    onEvent = () => {},
    fetchImpl = globalThis.fetch,
    sleepImpl = defaultSleep,
  } = options || {};

  if (!repositoryUrl || typeof repositoryUrl !== "string") {
    throw new Error("repositoryUrl is required (public GitHub repository URL).");
  }
  if (!email || typeof email !== "string") {
    throw new Error("email is required (delivery email address).");
  }
  if (!rapidApiKey || typeof rapidApiKey !== "string") {
    throw new Error("rapidApiKey is required (set RAPIDAPI_KEY or pass --api-key).");
  }

  const cleanBase = String(baseUrl).replace(/\/+$/, "");
  const clampedTimeout = Math.max(5, Math.min(170, Number(waitTimeoutSeconds) || 170));
  const headers = {
    "content-type": "application/json",
    "x-rapidapi-key": rapidApiKey,
    "x-rapidapi-host": rapidApiHost,
  };

  // 1. Submit repository analysis (POST /v1/reports)
  onEvent({ type: "submitting", repositoryUrl, commit });
  const createRes = await fetchImpl(`${cleanBase}/v1/reports`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      repository_url: repositoryUrl,
      email,
      commit,
      analysis_type: String(analysisType || "1"),
    }),
  });
  const createText = await createRes.text();
  let createBody = null;
  try {
    createBody = JSON.parse(createText);
  } catch {
    createBody = null;
  }
  if (!createRes.ok || !createBody?.job_id) {
    const detail = createBody?.message || createText.slice(0, 240);
    throw new Error(`POST /v1/reports failed (HTTP ${createRes.status}): ${detail}`);
  }

  const jobId = createBody.job_id;
  onEvent({
    type: "queued",
    jobId,
    status: createBody.status,
    estimatedWindow: createBody.estimated_window || null,
    cached: Boolean(createBody.cached),
  });

  // 2. Bounded long-poll until terminal status (completed | failed | quarantined)
  const deadline = Date.now() + Math.max(30_000, Number(maxTotalWaitMs) || 25 * 60 * 1000);
  let waitAttempt = 0;
  let finalStatus = createBody;

  if (createBody.status !== "completed") {
    while (true) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for job '${jobId}' to complete.`);
      }
      waitAttempt += 1;
      const waitRes = await fetchImpl(
        `${cleanBase}/v1/reports/${encodeURIComponent(jobId)}/wait?timeout=${clampedTimeout}`,
        { method: "GET", headers }
      );
      if (waitRes.status === 429 || waitRes.status === 503) {
        const retrySec = parseRetryAfterSeconds(waitRes.headers, 30);
        onEvent({ type: "backoff", jobId, httpStatus: waitRes.status, retryAfterSeconds: retrySec });
        await sleepImpl(retrySec * 1000);
        continue;
      }
      const waitText = await waitRes.text();
      let waitBody = null;
      try {
        waitBody = JSON.parse(waitText);
      } catch {
        waitBody = null;
      }
      if (!waitRes.ok || !waitBody?.status) {
        const detail = waitBody?.message || waitText.slice(0, 240);
        throw new Error(`GET /v1/reports/${jobId}/wait failed (HTTP ${waitRes.status}): ${detail}`);
      }
      finalStatus = waitBody;
      onEvent({
        type: "progress",
        jobId,
        attempt: waitAttempt,
        status: waitBody.status,
        state: waitBody.state || null,
        stage: waitBody.stage || null,
        progress: waitBody.progress || null,
        estimatedRemainingSeconds: waitBody.estimated_remaining_seconds ?? null,
      });

      if (waitBody.status === "completed") break;
      if (waitBody.status === "failed") {
        throw new Error(`Analysis failed for '${jobId}': ${waitBody.error || "unknown error"}`);
      }
      if (waitBody.status === "quarantined") {
        throw new Error(
          `Report '${jobId}' was held by final safety validation (quarantined; not billed). Contact support with this job ID.`
        );
      }
      const retrySec = parseRetryAfterSeconds(waitRes.headers, 5);
      await sleepImpl(Math.min(retrySec, 30) * 1000);
    }
  }

  // 3. Collect completed report (GET /v1/reports/{id}/result — single-fire billing)
  let resultRes;
  let resultBody = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    resultRes = await fetchImpl(
      `${cleanBase}/v1/reports/${encodeURIComponent(jobId)}/result`,
      { method: "GET", headers }
    );
    const resultText = await resultRes.text();
    try {
      resultBody = JSON.parse(resultText);
    } catch {
      resultBody = null;
    }
    if (resultRes.status === 200 && resultBody?.report) {
      break;
    }
    if ((resultRes.status === 202 || resultRes.status === 503 || resultRes.status === 429) && attempt < 3) {
      const retrySec = parseRetryAfterSeconds(resultRes.headers, 10);
      await sleepImpl(Math.min(retrySec, 30) * 1000);
      continue;
    }
    const detail = resultBody?.message || resultText.slice(0, 240);
    throw new Error(`GET /v1/reports/${jobId}/result failed (HTTP ${resultRes.status}): ${detail}`);
  }

  const reportsRemaining = resultRes.headers?.get?.("x-ratelimit-reports-remaining") ?? null;
  onEvent({
    type: "completed",
    jobId,
    score: resultBody.report?.score ?? null,
    verdict: resultBody.report?.verdict ?? null,
    emailStatus: resultBody.email_status ?? null,
    reportsRemaining,
  });

  return {
    ...resultBody,
    _meta: {
      reportsRemaining,
      waitAttempts: waitAttempt,
      finalStatus,
    },
  };
}
