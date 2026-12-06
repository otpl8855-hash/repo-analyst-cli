# `repo-analyst` CLI

Zero-dependency Node.js CLI for **[Repo Analyst on RapidAPI Hub](https://rapidapi.com/dihandff/api/repo-analyst1)** — submit any public GitHub repository, wait cleanly via bounded `/wait?timeout=170` long-polling, save structured JSON & Markdown reports, and optionally fail CI builds on `CRITICAL` or `HIGH` verified findings.

## Quick Start

```bash
export RAPIDAPI_KEY="your-rapidapi-key"

npx repo-analyst https://github.com/expressjs/cors \
  --email you@example.com \
  --out-md report.md \
  --out-json report.json \
  --fail-on-severity CRITICAL
```

## Key Features
- **Zero dependencies** (uses built-in Node >= 20 `fetch`).
- **Single-fire billing safe:** Uses `/wait?timeout=170` so multi-minute audits complete in 1–2 poll calls and fetches `/result` once.
- **CI severity gating:** Exit code `2` when Production/CI findings meet or exceed `--fail-on-severity` (`LOW` | `MEDIUM` | `HIGH` | `CRITICAL`).
- **Privacy by default:** Never prints your `RAPIDAPI_KEY` or email, and redacts raw `/downloads/` tokens unless `--show-download-url` is passed.

## Options

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--email` | `REPO_ANALYST_EMAIL` | *(required)* | Recipient email for `.md` attachment |
| `--api-key` | `RAPIDAPI_KEY` | *(required)* | RapidAPI subscriber key |
| `--host` | `REPO_ANALYST_RAPIDAPI_HOST` | `repo-analyst1.p.rapidapi.com` | RapidAPI host |
| `--commit` | — | `HEAD` | Commit SHA, branch, or tag |
| `--out-md` | — | `repo-analyst-report.md` | Output path for full Markdown report |
| `--out-json` | — | *(off)* | Optional output path for structured JSON |
| `--fail-on-severity` | — | `NONE` | Fail with exit `2` at `LOW`/`MEDIUM`/`HIGH`/`CRITICAL` |
| `--all-scopes` | — | `false` | Include test/example/docs scopes in severity gate |
| `--show-download-url` | — | `false` | Print raw download URL (redacted by default) |

## Pricing & API Access
Start with **1 free full audit/month** on the `BASIC` plan (`$0/mo`) or pay-as-you-go on `PRO` (`$0/mo + $3.50/report`):
https://rapidapi.com/dihandff/api/repo-analyst1
