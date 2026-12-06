#!/usr/bin/env node
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_RAPIDAPI_HOST,
  evaluateSeverityGate,
  formatExecutiveSummaryMarkdown,
  redactDownloadUrl,
  runRepoAudit,
} from "../src/client.mjs";

const VERSION = "0.1.0";

function printHelp() {
  console.log(`repo-analyst v${VERSION} — Deep commit-pinned GitHub repository audits via RapidAPI Hub

Usage:
  npx repo-analyst <github-repo-url> --email <address> [options]

Options:
  --email <addr>             Recipient email address for .md attachment (or env REPO_ANALYST_EMAIL)
  --api-key <key>            RapidAPI subscriber key (or env RAPIDAPI_KEY / REPO_ANALYST_RAPIDAPI_KEY)
  --host <hostname>          RapidAPI host (default: ${DEFAULT_RAPIDAPI_HOST})
  --commit <ref>             Commit SHA, branch, or tag (default: HEAD)
  --out-md <file>            Save full Markdown report to file (default: repo-analyst-report.md)
  --out-json <file>          Save structured JSON report to file (optional)
  --fail-on-severity <lvl>   Exit with code 2 if Production/CI findings >= NONE|LOW|MEDIUM|HIGH|CRITICAL
  --all-scopes               Apply --fail-on-severity across test/example/docs scopes too
  --show-download-url        Print the raw password-locked download URL to stdout (redacted by default)
  --quiet                    Suppress progress logs
  -h, --help                 Show help
  -v, --version              Show version

Example:
  RAPIDAPI_KEY=your_key npx repo-analyst https://github.com/expressjs/cors --email you@example.com --fail-on-severity CRITICAL
`);
}

function parseArgs(argv) {
  const opts = {
    repositoryUrl: null,
    email: process.env.REPO_ANALYST_EMAIL || "",
    apiKey: process.env.RAPIDAPI_KEY || process.env.REPO_ANALYST_RAPIDAPI_KEY || "",
    host: process.env.REPO_ANALYST_RAPIDAPI_HOST || DEFAULT_RAPIDAPI_HOST,
    commit: "HEAD",
    outMd: "repo-analyst-report.md",
    outJson: null,
    failOnSeverity: "NONE",
    allScopes: false,
    showDownloadUrl: false,
    quiet: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "-v" || arg === "--version") opts.version = true;
    else if (arg === "--all-scopes") opts.allScopes = true;
    else if (arg === "--show-download-url") opts.showDownloadUrl = true;
    else if (arg === "--quiet") opts.quiet = true;
    else if (arg === "--email") opts.email = argv[++i] || "";
    else if (arg === "--api-key") opts.apiKey = argv[++i] || "";
    else if (arg === "--host") opts.host = argv[++i] || DEFAULT_RAPIDAPI_HOST;
    else if (arg === "--commit") opts.commit = argv[++i] || "HEAD";
    else if (arg === "--out-md") opts.outMd = argv[++i] || "";
    else if (arg === "--out-json") opts.outJson = argv[++i] || "";
    else if (arg === "--fail-on-severity") opts.failOnSeverity = argv[++i] || "NONE";
    else if (!arg.startsWith("-") && !opts.repositoryUrl) opts.repositoryUrl = arg;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function writeOut(filePath, content) {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
  return abs;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(VERSION);
    return;
  }
  if (!opts.repositoryUrl) {
    printHelp();
    process.exit(1);
  }

  const log = (...args) => {
    if (!opts.quiet) console.error(...args);
  };

  const result = await runRepoAudit({
    repositoryUrl: opts.repositoryUrl,
    email: opts.email,
    rapidApiKey: opts.apiKey,
    rapidApiHost: opts.host,
    commit: opts.commit,
    onEvent: (ev) => {
      if (ev.type === "submitting") {
        log(`[repo-analyst] Submitting ${ev.repositoryUrl} (${ev.commit})...`);
      } else if (ev.type === "queued") {
        log(`[repo-analyst] Job ${ev.jobId} accepted (ETA: ${ev.estimatedWindow || "2-5 minutes"}, cached: ${ev.cached})`);
      } else if (ev.type === "progress") {
        const p = ev.progress?.passes_total
          ? ` [${ev.progress.passes_completed ?? 0}/${ev.progress.passes_total}]`
          : "";
        const eta = ev.estimatedRemainingSeconds != null ? ` eta=${ev.estimatedRemainingSeconds}s` : "";
        log(`[repo-analyst] status=${ev.status} stage=${ev.stage || "working"}${p}${eta}`);
      } else if (ev.type === "backoff") {
        log(`[repo-analyst] HTTP ${ev.httpStatus}; waiting ${ev.retryAfterSeconds}s before retry...`);
      }
    },
  });

  if (opts.outMd) {
    const mdPath = writeOut(opts.outMd, result.markdown_view || "");
    log(`[repo-analyst] Saved Markdown report: ${mdPath}`);
  }
  if (opts.outJson) {
    const jsonPath = writeOut(opts.outJson, JSON.stringify(result.report, null, 2));
    log(`[repo-analyst] Saved JSON report: ${jsonPath}`);
  }

  console.log(formatExecutiveSummaryMarkdown(result));
  if (opts.showDownloadUrl && result.download?.url) {
    console.log(`Direct Download URL (password = ${result.job_id}): ${result.download.url}`);
  } else if (result.download?.url) {
    log(`[repo-analyst] Download URL minted (${redactDownloadUrl(result.download.url)}; pass --show-download-url to print raw link)`);
  }

  const gate = evaluateSeverityGate(result.report, opts.failOnSeverity, {
    includeAllScopes: opts.allScopes,
  });
  if (!gate.passed) {
    console.error(
      `[repo-analyst] Severity gate FAILED: ${gate.matches.length} finding(s) >= ${gate.threshold}.`
    );
    process.exit(2);
  }
}

main().catch((err) => {
  console.error(`[repo-analyst] Error: ${err?.message || err}`);
  process.exit(1);
});
