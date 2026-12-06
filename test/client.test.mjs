import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateSeverityGate,
  formatExecutiveSummaryMarkdown,
  redactDownloadUrl,
  runRepoAudit,
} from "../src/client.mjs";

function jsonResponse(status, body, headers = {}) {
  const hdr = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdr.get(String(k).toLowerCase()) ?? null },
    text: async () => JSON.stringify(body),
  };
}

describe("repo-analyst CLI client", () => {
  test("runRepoAudit executes POST -> /wait -> /result and redacts download tokens", async () => {
    const calls = [];
    const mockFetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET" });
      if (url.endsWith("/v1/reports")) {
        return jsonResponse(202, {
          job_id: "job_cli000000000001",
          status: "queued",
          state: "in_progress",
          estimated_window: "2-3 minutes",
        });
      }
      if (url.includes("/wait?")) {
        if (calls.filter((c) => c.url.includes("/wait?")).length === 1) {
          return jsonResponse(200, {
            job_id: "job_cli000000000001",
            status: "processing",
            state: "in_progress",
            stage: "analysing",
            estimated_remaining_seconds: 40,
          }, { "retry-after": "1" });
        }
        return jsonResponse(200, {
          job_id: "job_cli000000000001",
          status: "completed",
          state: "complete",
          stage: "completed",
          email_status: "pending",
        });
      }
      if (url.endsWith("/result")) {
        return jsonResponse(200, {
          job_id: "job_cli000000000001",
          status: "completed",
          email_status: "sent",
          download: { url: `https://api.repoanalyst.com/downloads/${"a".repeat(64)}` },
          report: {
            score: 84,
            verdict: "HEALTHY",
            metadata: { commit: "1".repeat(40) },
            topFindings: [
              { severity: "HIGH", category: "security", scope: "production", path: "src/auth.js", startLine: 10, endLine: 22, title: "Missing token check" },
            ],
            domainFindings: [
              { severity: "HIGH", category: "security", scope: "production", path: "src/auth.js", startLine: 10, endLine: 22, title: "Missing token check" },
              { severity: "CRITICAL", category: "security", scope: "example", path: "examples/demo.js", startLine: 1, endLine: 5, title: "Hardcoded demo secret" },
            ],
          },
          markdown_view: "# Audit Report\n",
        }, { "x-ratelimit-reports-remaining": "3" });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const events = [];
    const result = await runRepoAudit({
      repositoryUrl: "https://github.com/expressjs/cors",
      email: "user@example.com",
      rapidApiKey: "test-key",
      fetchImpl: mockFetch,
      sleepImpl: async () => {},
      onEvent: (e) => events.push(e.type),
    });

    assert.equal(result.job_id, "job_cli000000000001");
    assert.equal(result._meta.reportsRemaining, "3");
    assert.deepEqual(events, ["submitting", "queued", "progress", "progress", "completed"]);

    const summary = formatExecutiveSummaryMarkdown(result);
    assert.match(summary, /84\/100 \(HEALTHY\)/);
    assert.match(summary, /\/downloads\/\[REDACTED\]/);
    assert.equal(summary.includes("a".repeat(64)), false);
    assert.equal(redactDownloadUrl(`https://api.repoanalyst.com/downloads/${"b".repeat(64)}`), "https://api.repoanalyst.com/downloads/[REDACTED]");
    assert.equal(evaluateSeverityGate(result.report, "CRITICAL").passed, true);
    assert.equal(evaluateSeverityGate(result.report, "CRITICAL", { includeAllScopes: true }).passed, false);
    assert.equal(evaluateSeverityGate(result.report, "HIGH").passed, false);
  });

  test("runRepoAudit exits immediately on quarantined status without looping", async () => {
    const mockFetch = async (url) => {
      if (url.endsWith("/v1/reports")) {
        return jsonResponse(202, { job_id: "job_quar00000000001", status: "queued" });
      }
      return jsonResponse(200, { job_id: "job_quar00000000001", status: "quarantined", state: "failed" });
    };
    await assert.rejects(
      () => runRepoAudit({
        repositoryUrl: "https://github.com/expressjs/cors",
        email: "user@example.com",
        rapidApiKey: "test-key",
        fetchImpl: mockFetch,
        sleepImpl: async () => {},
      }),
      /quarantined/i
    );
  });
});
