# t3-agent-bridge

Local-first, zero-API-credit bridge that keeps **Claude Code**, **Codex**, **Antigravity**, **OpenCode**, and **T3 Code** working as one unified workspace.

> Status: early design and v0.1 scaffold.

## Why this exists

Developers running multiple flat-rate coding agents in the same repositories hit four recurring walls:

1. **Fragmented projects:** The same repository ends up split across multiple local folders and separate agent histories.
2. **Siloed conversations:** Switching from Codex to Claude Code or Antigravity forces you to re-explain what the previous agent just did.
3. **One-way imports:** Existing tools import threads into T3 Code, but do not let you merge threads across agents or share live context back out to every CLI.
4. **Repeated permissions and MCP setup:** Trusted folder permissions and MCP server definitions have to be configured separately across JSON and TOML files.

## Planned Capabilities

- **`unify`** — Group multiple local folders into a single T3 Code project (`t3 project add --track`) and import native (**Codex**, **Claude Code**) and ACP (**Antigravity**, **OpenCode**) conversations clearly separated by agent.
- **`merge-threads`** — Select conversations from different agents in a project and assemble a single chronological, agent-labeled handoff transcript, optionally opening it directly as a new thread in T3 Code via `t3 thread start`. Original threads are never modified or deleted.
- **`sync`** — Generate a per-project `AGENT_CONTEXT.md` split by agent (hidden from Git via `.git/info/exclude`), manage global agent rules (`setup-rules`), and run safely in the background (`--on`, `--off`, `--status`).
- **`sync-trust`** — Sync trusted workspace folders across T3 Code, Claude Code (`~/.claude.json`), and Codex (`~/.codex/config.toml`) with `--dry-run` by default and automatic backups.
- **`sync-mcp`** *(v0.2)* — Translate and synchronize MCP server configs across Claude Code JSON, Antigravity JSON, and Codex TOML without exposing secrets.

## Design Principles

- **100% local, zero extra API credits:** Works purely with local session stores and official T3 Code CLI/WebSocket APIs.
- **Safe by default:** Non-destructive merges, `--dry-run` defaults for config writes, automatic backups, and no `cmd.exe` shell invocation on Windows.
- **Cross-platform:** Windows, macOS, and Linux.

See [ROADMAP.md](ROADMAP.md) for the full v0.1 / v0.2 specification.

## License

[MIT](LICENSE)
