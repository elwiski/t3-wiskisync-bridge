# Roadmap and Architecture (`t3-wiskisync`)

## Goals

Build a clean, cross-platform (Windows, macOS, Linux), zero-dependency open-source CLI (MIT) that unifies projects, threads, shared context, folder trust, and MCP servers across:

- **T3 Code** (Desktop and CLI, official `t3` CLI + `orchestrationProtocol=2` WebSocket)
- **Claude Code** (`~/.claude/projects`, `~/.claude.json`, `~/.claude/CLAUDE.md`)
- **Codex** (`~/.codex/sessions`, `~/.codex/config.toml`, `~/.codex/AGENTS.md`)
- **Antigravity** (ACP sessions via T3 + `~/.gemini/config/mcp_config.json`, `~/.gemini/config/GEMINI.md`)
- **OpenCode** (ACP sessions via T3)

---

## v0.1 — Core Workspace, Threads, Merging & Trust

### 1. Cross-platform safe T3 launcher (no `cmd.exe`)
- Resolve `t3` on macOS/Linux directly on `PATH`.
- On Windows, parse both standalone 2-line `t3.cmd` shims and the official T3 Code Desktop launcher (`ELECTRON_RUN_AS_NODE=1` + `T3 Code*.exe` + `resources\server.asar\apps\server\dist\bin.mjs`) directly without invoking `cmd.exe`.
- Support zero-config workspace discovery:
  - Current directory (default)
  - `--from-t3` (discover all projects already registered in T3 Code)
  - Optional `workspace-manifest.json` for large multi-project setups.

### 2. `unify` — One T3 project across multiple folders + all 4 agents imported
- Group multiple local folders of the same project into a single T3 Code project using official `t3 project add --title <name> --track <extra-dir> <primary-dir>`.
- Import conversations keeping each provider clearly separated:
  - Native import (`agentSessions.import`): **Codex** and **Claude Code**.
  - ACP import (`server.getConfig` -> `server.listAcpRegistrySessions` -> `server.importAcpRegistrySession`): **Antigravity** and **OpenCode**.
- Stream-safe reader for very large `.jsonl` session files (>500 MB) using head + tail binary seek.

### 3. `merge-threads` — Manual cross-agent thread merger
- List all conversations for a project with numbered tags: `[Codex]`, `[Claude]`, `[Antigravity]`, `[OpenCode]`, `[T3]`.
- Let the user select any subset of threads to merge chronologically into a clean Markdown handoff clearly divided by agent sections (`## [Codex] ...`, `## [Claude Code] ...`, `## [Antigravity] ...`).
- Optional `--into-t3 --provider <provider>` flag opens the merged handoff directly as a new native thread in T3 Code using `t3 thread start <project> --title "Merged: ..." -`.
- Strictly non-destructive: original threads and provider files are never altered or deleted.

### 4. `sync` — Shared per-project `AGENT_CONTEXT.md` + Rules + Background Daemon
- Generate `AGENT_CONTEXT.md` inside each workspace, divided into clean per-agent sections (**T3 Code**, **Claude Code**, **Codex**, **Antigravity**) with recent turns and resume commands.
- Automatically hide `AGENT_CONTEXT.md` in `.git/info/exclude` (never pollutes `git status` or commits).
- `setup-rules` / `uninstall-rules`: safely inject/remove a marked instruction block in `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.gemini/config/GEMINI.md`.
- Daemon controls (`--on`, `--off`, `--status`, lockfile, rolling log): Windows Task Scheduler on Windows, `launchd` on macOS, `systemd`/cron helper on Linux.

### 5. `sync-trust` — Synchronize trusted folders across agents
- Collect trusted workspace folders from T3 Code (`projection_projects` + `tracked_folders_json`), Claude Code (`~/.claude.json` `hasTrustDialogAccepted`), and Codex (`~/.codex/config.toml` `[projects."..."]`).
- Default to `--dry-run` showing exact diffs; `--apply` creates timestamped backups before writing.

### 6. Quality & Release Readiness
- Synthetic unit & integration test suite (no real user data, includes >500 MB streaming mock, `.git/info/exclude` verification, Windows `t3.cmd` parser tests, and mock T3 WebSocket RPC tests).
- GitHub Actions CI matrix across Linux, macOS, and Windows.

---

## v0.2 — Unified MCP Configuration Sync (`sync-mcp`) *(implemented)*

- Read/write neutral MCP server definitions (stdio + HTTP/SSE) and sync across:
  - Claude Code (`~/.claude.json` `mcpServers`)
  - Antigravity (`~/.gemini/config/mcp_config.json` `mcpServers`)
  - Codex (`~/.codex/config.toml` `[mcp_servers.*]`)
- Dry-run preview by default, automatic config backups, and redaction of tokens/headers in all terminal output and logs.

---

## v0.3 — Plan- & Strength-Aware Multi-Agent Workflow Recommender *(implemented in v0.2.0)*

- Auto-detect active providers from T3 Code (`settings.json`) and installed CLI versions (`t3`, `claude`, `codex`, `agy`, `opencode`).
- Versioned capability matrix (`profiles/workflows.json`) + quota-balanced multi-agent recommendations (`workflow list`, `workflow suggest`).
- Live Step 1 launching (`workflow launch`) combining a task objective and merged cross-agent threads directly into T3 Code.
- Unified local `TASKS.md` task board (`tasks list/add/move/next`) with deterministic priority sorting and duplicate prevention, plus interactive thread merging (`merge -i`).

---

## v0.4 — Modular Pluggable Workflow Chains & Swappable Adapters *(next vision)*

Evolve `t3-wiskisync-bridge` into a tool-agnostic, zero-lock-in workflow compiler where every team can add/remove chain blocks and swap providers without rewriting their engineering process:

- **Declarative per-project workflow chains (`.t3-wiskisync/workflow.json`):** add, remove, or reorder typed blocks (`intake`, `agent`, `automated-check`, `human-gate`, `observability`, `publish-docs`) using a uniform `context -> block -> ok | fail | blocked_for_human` contract.
- **Cost-first routing & 2-failure escalation rule:** route routine/repetitive steps to the lowest-cost capable agent, automatically escalating to a flagship model after 2 consecutive failures or when shared contracts/modules are touched.
- **5 swappable adapter slots (zero vendor lock-in):**
  1. **Tracker:** Linear, Jira, GitHub Issues, Plane, or local `TASKS.md`.
  2. **Human notifications & sign-off:** Slack, Teams, Discord, Telegram, or terminal prompts.
  3. **Git & CI:** GitHub, GitLab, or Forgejo (delegating heavy execution to existing CI runners rather than reinventing CI).
  4. **Observability:** Grafana, Sentry, Datadog, or local test/log checks.
  5. **Agents / IDE (BYOS):** T3 Code, Claude Code, Codex, Antigravity, OpenCode, or future local agents.

---

## Mobile / Multi-device Workflow Note

- To avoid duplicate cloud vs. desktop project copies, document the recommended workflow using T3 Code's built-in remote access (`t3 up` / `t3 pair`) so mobile sessions act directly on the same desktop workspace, while `unify` handles merging any existing duplicated local clones.
