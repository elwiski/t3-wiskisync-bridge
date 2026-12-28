# t3-wisksync-bridge

Local-first, zero-dependency, zero-API-credit bridge that unifies **T3 Code**, **Claude Code**, **Codex**, **Antigravity**, and **OpenCode** into one coherent workspace on **Windows, macOS, and Linux**.

```mermaid
flowchart LR
  subgraph Agents["Local Coding Agents"]
    CC["Claude Code<br/>~/.claude"]
    CX["Codex<br/>~/.codex"]
    AG["Antigravity<br/>~/.gemini"]
    OC["OpenCode<br/>ACP"]
  end

  BRIDGE["t3-wisksync-bridge<br/>unify · merge · sync · trust · mcp"]

  T3["T3 Code<br/>1 Unified Project<br/>Tagged Threads per Agent"]
  CTX["AGENT_CONTEXT.md<br/>Hidden via .git/info/exclude"]

  Agents <--> BRIDGE
  BRIDGE --> T3
  BRIDGE --> CTX
```

## What makes `t3-wisksync-bridge` different

Most session sync tools only import transcripts into T3 Code one way. **`t3-wisksync-bridge`** solves the full multi-agent workflow:

| Command | What it does |
| --- | --- |
| `t3-wisksync doctor` | Checks T3 CLI (Windows Electron-as-Node `.asar` safe, no `cmd.exe`), backend status, projects, folder trust, MCP servers, and daemon status. |
| `t3-wisksync unify <dir1> [dir2 ...]` | Groups duplicated or split folders into **one single T3 Code project** (`t3 project add --track`) and imports both native (**Codex**, **Claude Code**) and ACP (**Antigravity**, **OpenCode**) conversations clearly labeled by agent. |
| `t3-wisksync threads [--project <dir>]` | Lists all conversations for a project across T3, Claude Code, Codex, and Antigravity with numbered refs (`codex:1`, `claude:1`, `agy:1`, `t3:1`). |
| `t3-wisksync merge --threads <list\|all>` | Merges selected threads from different agents chronologically into one clean agent-labeled handoff Markdown file, and with `--into-t3` opens it directly as a new native thread in T3 Code via `t3 thread start`. Original threads are never modified or deleted. |
| `t3-wisksync sync [--from-t3] [--import-t3]` | Generates per-project `AGENT_CONTEXT.md` split by agent (automatically hidden in `.git/info/exclude` so Git stays clean) and handles huge `>500 MB` `.jsonl` transcripts via head+tail streaming seek. |
| `t3-wisksync setup-rules` / `uninstall-rules` | Safely injects or removes a marked instruction block in `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md` without overwriting your personal rules. |
| `t3-wisksync trust` | Syncs trusted project folders across T3 Code, Claude Code (`~/.claude.json`), and Codex (`~/.codex/config.toml`) with `--dry-run` by default and automatic timestamped backups. |
| `t3-wisksync mcp` | Translates and syncs **HTTP/SSE** and **stdio** MCP server definitions across Claude Code JSON, Antigravity JSON, and Codex TOML, redacting tokens/secrets from all output and backing up files before writing. |
| `t3-wisksync daemon <on\|off\|status>` | Manages automatic background sync (Windows Task Scheduler via hidden wrapper, macOS `launchd`, Linux cron helper). |

## Quick Start

Requires **Node.js 22.13+** (uses built-in `node:sqlite`, zero external `npm` dependencies) or **Bun**.

```bash
git clone https://github.com/elwiski/t3-wisksync-bridge.git
cd t3-wisksync-bridge

# Check your local setup (read-only)
node bin/t3-wisksync.mjs doctor

# Preview unifying two folders into 1 T3 Code project
node bin/t3-wisksync.mjs unify --title "My App" ./my-app ./my-app-old
node bin/t3-wisksync.mjs unify --title "My App" ./my-app ./my-app-old --apply

# List all conversations for the current project across agents
node bin/t3-wisksync.mjs threads --project .

# Manually merge 3 cross-agent conversations into 1 T3 Code thread
node bin/t3-wisksync.mjs merge --project . --threads codex:1,claude:1,agy:1 --into-t3 --apply

# Preview & apply folder trust and MCP server sync across agents
node bin/t3-wisksync.mjs trust
node bin/t3-wisksync.mjs trust --apply
node bin/t3-wisksync.mjs mcp
node bin/t3-wisksync.mjs mcp --apply
```

Install the `t3-wisksync` command globally:

```bash
npm link
t3-wisksync --help
```

## Safety Guarantees

- **Dry-run by default** on `unify`, `merge`, `trust`, `mcp`, `setup-rules`, and `uninstall-rules` (pass `--apply` to write).
- **Automatic timestamped backups** under `~/.t3-wisksync/backups/` before modifying `~/.claude.json`, `~/.codex/config.toml`, `mcp_config.json`, or global rule files.
- **Zero `cmd.exe` shell execution on Windows:** parses standalone `t3.cmd` and T3 Code Desktop Electron-as-Node `.asar` launchers directly with strict `.exe`/`.asar` validation.
- **Secret redaction:** bearer tokens, API keys, and auth headers are masked (`***REDACTED***`) in previews and JSON output.
- **Non-destructive:** original provider transcripts and T3 threads are never modified or deleted.

## Mobile + Desktop Tip

To avoid creating duplicate cloud/mobile project copies, use T3 Code's built-in remote access (`t3 up` / `t3 pair`) from your phone so mobile sessions run directly against your desktop workspace, and use `t3-wisksync unify` to consolidate any existing split clones.

## Running Tests

```bash
npm test
# or with Bun
npm run test:bun
```

## License

[MIT](LICENSE)
