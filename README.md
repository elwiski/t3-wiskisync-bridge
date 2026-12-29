# t3-wiskisync-bridge

[![CI](https://github.com/elwiski/t3-wiskisync-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/elwiski/t3-wiskisync-bridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![Node.js >=22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen.svg)](package.json)

Local-first, zero-dependency, zero-API-credit **universal N-to-N bridge & 2-layer shift handoff** connecting **Claude Code**, **Codex**, **Antigravity**, **OpenCode**, **T3 Code**, **Orca**, and any ADE on **Windows, macOS, and Linux**.

```mermaid
flowchart LR
  subgraph Sources["Any Agent or ADE"]
    CC["Claude Code"]
    CX["Codex"]
    AG["Antigravity"]
    OC["OpenCode"]
    T3S["T3 Code"]
  end

  HUB["wiskisync / t3-wiskisync<br/>Canonical Hub (.wiskisync/)<br/>2-Layer Shift Handoff"]

  subgraph Targets["Any Target Workbench"]
    T3D["T3 Code (native CLI)"]
    AGD["Antigravity (ConversationService API)"]
    CLID["Claude / Codex CLI"]
    ADE["Orca / Conductor / Superset / Portable"]
  end

  Sources <--> HUB
  HUB --> Targets
```

## What makes `t3-wiskisync-bridge` (`wiskisync`) different

Most session sync tools only import transcripts one way into one UI. **`wiskisync` (`t3-wiskisync-bridge`)** uses a **Hub-and-Spoke canonical model** and a **2-Layer Shift Handoff** (compact high-signal brief + full archived transcript in `.wiskisync/threads/`) so you can switch between **any agent and any ADE** without losing memory or flooding the target model's context window:

| Command | What it does |
| --- | --- |
| `wiskisync detect` | Auto-detects installed & running agents/ADEs (**T3 Code**, **Antigravity**, **Claude Code**, **Codex**, **OpenCode**, **Orca**, **Cursor**, **Conductor**, **Superset**, and **Portable**). |
| `wiskisync handoff --from <src> --to <dst>` | **2-layer N-to-N shift handoff**: writes a compact Layer-1 brief (`.wiskisync/handoff-latest.md`) + full canonical Layer-2 archive (`.wiskisync/threads/*.md` & `.json`) and delivers directly to **Antigravity** (native `ConversationService` API), **T3 Code**, **Codex / Claude CLI**, **Orca**, or **Portable**. |
| `t3-wiskisync doctor` | Checks T3 CLI (Windows Electron-as-Node `.asar` safe, no `cmd.exe`), detected workbenches, backend status, projects, folder trust, MCP servers, and daemon status. |
| `t3-wiskisync unify <dir1> [dir2 ...]` | Groups duplicated or split folders into **one single T3 Code project** (`t3 project add --track`) and imports both native (**Codex**, **Claude Code**) and ACP (**Antigravity**, **OpenCode**) conversations clearly labeled by agent. |
| `t3-wiskisync threads [--project <dir>]` | Lists all conversations for a project across T3, Claude Code, Codex, and Antigravity with numbered refs (`codex:1`, `claude:1`, `agy:1`, `t3:1`). |
| `t3-wiskisync merge [--threads <list> \| -i]` | Merges selected threads (or interactively with `-i`) chronologically into one clean agent-labeled handoff Markdown file, and with `--into-t3` opens it directly as a new native thread in T3 Code via `t3 thread start`. Original threads are never modified or deleted. |
| `t3-wiskisync sync [--from-t3] [--import-t3]` | Generates per-project `AGENT_CONTEXT.md` split by agent (automatically hidden in `.git/info/exclude` so Git stays clean) and handles huge `>500 MB` `.jsonl` transcripts via head+tail streaming seek. |
| `t3-wiskisync setup-rules` / `uninstall-rules` | Safely injects or removes a marked instruction block in `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md` without overwriting your personal rules. |
| `t3-wiskisync trust` | Syncs trusted project folders across T3 Code, Claude Code (`~/.claude.json`), and Codex (`~/.codex/config.toml`) with `--dry-run` by default and automatic timestamped backups. |
| `t3-wiskisync mcp` | Translates and syncs **HTTP/SSE** and **stdio** MCP server definitions across Claude Code JSON, Antigravity JSON, and Codex TOML, redacting tokens/secrets from all output and backing up files before writing. |
| `t3-wiskisync workflow <list\|suggest\|launch>` | Detects active T3 Code providers & installed CLI versions, recommends quota-balanced multi-agent workflows (`profiles/workflows.json`), and launches Step 1 directly into T3 Code with merged cross-agent context (`workflow launch`). |
| `t3-wiskisync tasks <list\|add\|move\|next>` | Single local `TASKS.md` task board shared across all agents with deterministic priority sorting (`In Progress -> Blocked -> Todo P0..P3 -> Done`) and automatic duplicate detection (complements Linear for smaller local repos). |
| `t3-wiskisync daemon <on\|off\|status>` | Manages automatic background sync (Windows Task Scheduler via hidden wrapper, macOS `launchd`, Linux cron helper). |

## Quick Start

Requires **Node.js 22.13+** (uses built-in `node:sqlite`, zero external `npm` dependencies) or **Bun**.

```bash
git clone https://github.com/elwiski/t3-wiskisync-bridge.git
cd t3-wiskisync-bridge

# Detect all installed agents & ADEs
wiskisync detect

# 2-Layer handoff from Codex -> Antigravity (dry-run, then apply)
wiskisync handoff --from codex --to antigravity --project .
wiskisync handoff --from codex --to antigravity --project . --apply

# Hand off from Antigravity -> Codex, or all agents -> Orca / T3 / Portable
wiskisync handoff --from antigravity --to codex --project . --apply
wiskisync handoff --from all --to orca --project . --apply

# Check your local setup (read-only)
node bin/t3-wiskisync.mjs doctor

# Preview unifying two folders into 1 T3 Code project
node bin/t3-wiskisync.mjs unify --title "My App" ./my-app ./my-app-old
node bin/t3-wiskisync.mjs unify --title "My App" ./my-app ./my-app-old --apply

# List all conversations for the current project across agents
node bin/t3-wiskisync.mjs threads --project .

# Manually merge 3 cross-agent conversations into 1 T3 Code thread
node bin/t3-wiskisync.mjs merge --project . --threads codex:1,claude:1,agy:1 --into-t3 --apply

# Preview & apply folder trust and MCP server sync across agents
node bin/t3-wiskisync.mjs trust
node bin/t3-wiskisync.mjs trust --apply
node bin/t3-wiskisync.mjs mcp
node bin/t3-wiskisync.mjs mcp --apply
```

Install the `t3-wiskisync` command globally:

```bash
npm link
t3-wiskisync --help
```

## Safety Guarantees

- **Dry-run by default** on `unify`, `merge`, `trust`, `mcp`, `setup-rules`, and `uninstall-rules` (pass `--apply` to write).
- **Automatic timestamped backups** under `~/.t3-wiskisync/backups/` before modifying `~/.claude.json`, `~/.codex/config.toml`, `mcp_config.json`, or global rule files.
- **Zero `cmd.exe` shell execution on Windows:** parses standalone `t3.cmd` and T3 Code Desktop Electron-as-Node `.asar` launchers directly with strict `.exe`/`.asar` validation.
- **Secret redaction:** bearer tokens, API keys, and auth headers are masked (`***REDACTED***`) in previews and JSON output.
- **Non-destructive:** original provider transcripts and T3 threads are never modified or deleted.

## Mobile + Desktop Tip

To avoid creating duplicate cloud/mobile project copies, use T3 Code's built-in remote access (`t3 up` / `t3 pair`) from your phone so mobile sessions run directly against your desktop workspace, and use `t3-wiskisync unify` to consolidate any existing split clones.

## Running Tests

```bash
npm test
# or with Bun
npm run test:bun
```

## License

[MIT](LICENSE)
