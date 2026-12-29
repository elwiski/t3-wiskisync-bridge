#!/usr/bin/env node
// Silence Node 22's noisy built-in SQLite ExperimentalWarning while preserving all other warnings.
const _origEmitWarning = process.emitWarning.bind(process)
process.emitWarning = (warning, ...args) => {
  const msg = typeof warning === 'string' ? warning : warning?.message || ''
  if (msg.includes('SQLite is an experimental feature')) return
  return _origEmitWarning(warning, ...args)
}

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
const PKG = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'))

const HELP = `t3-wiskisync v${PKG.version} — Cross-agent workspace, thread, trust, MCP & workflow bridge for T3 Code

Usage:
  t3-wiskisync <command> [options]

Commands:
  doctor                          Verify T3 CLI, backend, projects, trust & MCP stores
  unify <dir1> [dir2 ...]         Unify local folders into 1 T3 project + import all agents (Native + ACP)
  threads [--project <dir>]       List conversations across T3, Claude Code, Codex & Antigravity
  merge --threads <list|all>      Merge selected conversations chronologically into 1 handoff (+ --into-t3)
  sync [dir ...]                  Generate per-agent AGENT_CONTEXT.md (hidden in .git/info/exclude)
  setup-rules                     Install marked cross-agent context rules in CLAUDE.md, AGENTS.md, GEMINI.md
  uninstall-rules                 Remove marked cross-agent context rules cleanly
  trust                           Sync trusted workspace folders across T3, Claude Code & Codex
  mcp                             Sync MCP server definitions across Claude Code, Antigravity & Codex
  workflow <list|suggest>         Recommend a quota-balanced multi-agent T3 workflow for your active plans
  daemon <on|off|status>          Manage background automatic sync service

Common flags:
  --apply                         Apply changes (most write commands default to safe dry-run)
  --dry-run                       Preview changes without writing files
  --json                          Print machine-readable JSON output
  --version, -v                   Show CLI version
  --help, -h                      Show this help text

Examples:
  t3-wiskisync doctor
  t3-wiskisync unify --title "My App" ./main-repo ./old-copy --apply
  t3-wiskisync threads --project .
  t3-wiskisync merge --project . --threads codex:1,claude:1,agy:1 --into-t3 --apply
  t3-wiskisync sync --from-t3 --import-t3
  t3-wiskisync trust --apply
  t3-wiskisync mcp --apply
  t3-wiskisync workflow suggest --goal feature --save
`

function parseCliArgs(argv) {
  const flags = { _: [] }
  const multiFlags = new Set(['extra', 'add', 'dir'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('-')) {
      flags._.push(arg)
      continue
    }
    if (arg === '-h' || arg === '--help') {
      flags.help = true
      continue
    }
    if (arg === '-v' || arg === '--version') {
      flags.version = true
      continue
    }
    const clean = arg.replace(/^--?/, '')
    const eq = clean.indexOf('=')
    if (eq > 0) {
      const k = clean.slice(0, eq)
      const v = clean.slice(eq + 1)
      if (multiFlags.has(k)) {
        flags[k] = flags[k] || []
        flags[k].push(v)
      } else {
        flags[k] = v
      }
      continue
    }
    const booleanFlags = new Set([
      'apply',
      'dry-run',
      'json',
      'from-t3',
      'import-t3',
      'no-acp',
      'into-t3',
      'include-missing',
      'no-dedup',
      'no-balance',
      'save',
    ])
    if (booleanFlags.has(clean)) {
      flags[clean] = true
      continue
    }
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('-')) {
      if (multiFlags.has(clean)) {
        flags[clean] = flags[clean] || []
        flags[clean].push(next)
      } else {
        flags[clean] = next
      }
      i += 1
    } else {
      flags[clean] = true
    }
  }
  return flags
}

function emit(data, asJson, humanPrinter) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2))
  } else {
    humanPrinter(data)
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  if (args.version) {
    console.log(PKG.version)
    return
  }
  const cmd = args._[0]
  if (args.help || !cmd || cmd === 'help') {
    console.log(HELP)
    return
  }

  // Dynamic imports run after the SQLite ExperimentalWarning filter is active.
  const [
    { runContextSync, setupGlobalRules, uninstallGlobalRules },
    { daemonStatus, disableDaemon, enableDaemon },
    { syncMcpServers },
    { mergeThreads },
    { collectProjectThreads, loadT3Projects },
    { getT3RuntimeOrigin, getT3Version, resolveT3Command },
    { syncTrustedFolders },
    { unifyProject },
    { defaultHomes, displayPath },
    { listWorkflowCatalog, suggestWorkflow },
  ] = await Promise.all([
    import('../src/context-sync.mjs'),
    import('../src/daemon.mjs'),
    import('../src/mcp-sync.mjs'),
    import('../src/merge.mjs'),
    import('../src/providers.mjs'),
    import('../src/t3-launcher.mjs'),
    import('../src/trust-sync.mjs'),
    import('../src/unify.mjs'),
    import('../src/utils.mjs'),
    import('../src/workflow-advisor.mjs'),
  ])

  const homes = defaultHomes()
  const asJson = Boolean(args.json)

  if (cmd === 'doctor') {
    const spec = resolveT3Command({ t3Home: homes.t3 })
    const t3Version = getT3Version({ t3Home: homes.t3 })
    const origin = getT3RuntimeOrigin(homes.t3)
    const projects = loadT3Projects(homes)
    const trust = syncTrustedFolders({ homes, apply: false })
    const mcp = syncMcpServers({ homes, apply: false })
    const daemon = daemonStatus({ homes })
    const wf = listWorkflowCatalog(homes)

    const report = {
      version: PKG.version,
      platform: process.platform,
      node: process.version,
      t3: {
        cliResolved: Boolean(spec),
        version: t3Version,
        backendOrigin: origin,
        projectsCount: projects.length,
        activeProviders: wf.detectedProviders.map((p) => p.provider),
      },
      trust: trust.totals,
      mcp: mcp.discovered,
      daemon: daemon.scheduler,
    }
    emit(report, asJson, (r) => {
      console.log(`t3-wiskisync v${r.version} (${r.platform}, Node ${r.node})`)
      console.log(`- T3 CLI:       ${r.t3.version || 'NOT FOUND'}`)
      console.log(`- T3 Backend:   ${r.t3.backendOrigin || 'not running'}`)
      console.log(`- T3 Projects:  ${r.t3.projectsCount}`)
      console.log(`- T3 Providers: ${r.t3.activeProviders.join(', ') || '(none detected)'}`)
      console.log(
        `- Trust dirs:   T3=${r.trust.t3}, Claude=${r.trust.claude}, Codex=${r.trust.codex} (union=${r.trust.unified})`,
      )
      console.log(
        `- MCP servers:  Claude=[${r.mcp.claude.join(', ')}], Antigravity=[${r.mcp.antigravity.join(', ')}], Codex=[${r.mcp.codex.join(', ')}]`,
      )
      console.log(`- Daemon:       ${r.daemon.state}`)
    })
    return
  }

  if (cmd === 'unify') {
    const dirs = [...args._.slice(1), ...(args.dir || []), ...(args.extra || [])]
    const res = await unifyProject({
      title: args.title,
      dirs: dirs.length > 0 ? dirs : [process.cwd()],
      includeAcp: !args['no-acp'],
      apply: Boolean(args.apply),
      homes,
    })
    emit(res, asJson, (r) => {
      console.log(`[${r.plan.mode}] Unify project "${r.plan.title}"`)
      console.log(`  Primary: ${r.plan.primaryDir}`)
      if (r.plan.trackedDirs.length) console.log(`  Tracked: ${r.plan.trackedDirs.join(', ')}`)
      const d = r.plan.discoveredThreads
      console.log(
        `  Threads found: ${d.total} (T3=${d.t3}, Claude=${d.claude}, Codex=${d.codex}, Antigravity=${d.antigravity})`,
      )
      if (!r.applied) {
        console.log('  Run with --apply to register in T3 Code and import all native + ACP threads.')
      } else {
        console.log(`  Applied! T3 projectId=${r.applied.projectId}`)
        const s = r.applied.importSummary
        console.log(`  Native imported: +${s.native.imported} (skipped ${s.native.skipped})`)
        for (const a of s.acp) {
          console.log(`  ACP [${a.name}] imported: +${a.imported} (skipped ${a.skipped})`)
        }
      }
    })
    return
  }

  if (cmd === 'threads') {
    const projDir = displayPath(path.resolve(args.project || args._[1] || process.cwd()))
    const allDirs = [projDir, ...(args.extra || []).map((d) => displayPath(path.resolve(d)))]
    const threads = collectProjectThreads(allDirs, homes, { dedup: !args['no-dedup'] })
    emit({ projectDir: projDir, count: threads.length, threads }, asJson, (r) => {
      console.log(`Threads for ${r.projectDir} (${r.count} found):`)
      if (r.count === 0) {
        console.log('  No conversations found for this folder.')
        return
      }
      for (const t of r.threads) {
        const stamp = String(t.updatedAt || '').slice(0, 16).replace('T', ' ')
        const stateTag = t.syncState === 'local-only' ? 'local' : 'T3'
        console.log(`  #${t.index} [${t.ref}] [${t.providerBadge} | ${stateTag}] (${stamp}) ${t.title}`)
      }
    })
    return
  }

  if (cmd === 'merge') {
    const res = mergeThreads({
      projectDir: args.project || args._[1] || process.cwd(),
      extraDirs: args.extra || [],
      selector: args.threads || 'all',
      title: args.title,
      intoT3: Boolean(args['into-t3']),
      provider: args.provider,
      model: args.model,
      apply: Boolean(args.apply),
      homes,
    })
    emit(res, asJson, (r) => {
      console.log(`[${r.mode}] Merge ${r.selectedCount} threads -> "${r.title}"`)
      for (const s of r.selected) {
        console.log(`  - #${s.index} [${s.ref}] [${s.providerBadge}] ${s.title}`)
      }
      console.log(`  Output: ${r.outputFile} (${r.markdownPreviewBytes} bytes)`)
      if (r.t3ThreadId) console.log(`  New T3 thread created: ${r.t3ThreadId}`)
      else if (r.mode === 'dry-run') {
        console.log('  Run with --apply (and optionally --into-t3) to write the merged handoff.')
      }
    })
    return
  }

  if (cmd === 'sync') {
    const apply = args['dry-run'] ? false : true
    const res = await runContextSync({
      dirs: args._.slice(1),
      fromT3: Boolean(args['from-t3']),
      manifestPath: args.manifest,
      importT3: Boolean(args['import-t3']),
      includeAcp: !args['no-acp'],
      apply,
      homes,
    })
    emit(res, asJson, (r) => {
      if (r.skipped) {
        console.log(`Skipped sync: ${r.reason}`)
        return
      }
      console.log(`[${r.mode}] Synced ${r.projectsSynced} project(s).`)
      for (const p of r.projects) {
        const c = p.counts
        console.log(
          `  - ${p.title}: T3=${c.t3}, Claude=${c.claude}, Codex=${c.codex}, Agy=${c.antigravity} (gitExcluded=${p.gitExcluded})`,
        )
      }
    })
    return
  }

  if (cmd === 'setup-rules' || cmd === 'uninstall-rules') {
    const res =
      cmd === 'setup-rules'
        ? setupGlobalRules({ apply: Boolean(args.apply), homes })
        : uninstallGlobalRules({ apply: Boolean(args.apply), homes })
    emit(res, asJson, (r) => {
      console.log(`[${r.mode}] ${cmd}:`)
      for (const c of r.changes) {
        console.log(`  - ${c.agent} (${c.file}): ${c.action}`)
      }
      if (r.mode === 'dry-run') console.log('  Run with --apply to write changes (backups created automatically).')
    })
    return
  }

  if (cmd === 'trust') {
    const res = syncTrustedFolders({
      extraDirs: args.add || [],
      includeMissing: Boolean(args['include-missing']),
      apply: Boolean(args.apply),
      homes,
    })
    emit(res, asJson, (r) => {
      console.log(
        `[${r.mode}] Folder Trust Sync (T3=${r.totals.t3}, Claude=${r.totals.claude}, Codex=${r.totals.codex}, Union=${r.totals.unified})`,
      )
      console.log(`  + Add to Claude Code: ${r.addToClaude.length}`)
      for (const d of r.addToClaude) console.log(`      ${d}`)
      console.log(`  + Add to Codex:       ${r.addToCodex.length}`)
      for (const d of r.addToCodex) console.log(`      ${d}`)
      if (r.backups.length) console.log(`  Backups: ${r.backups.join(', ')}`)
      if (r.mode === 'dry-run' && (r.addToClaude.length || r.addToCodex.length)) {
        console.log('  Run with --apply to write changes with automatic backups.')
      }
    })
    return
  }

  if (cmd === 'mcp') {
    const only = args.only ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean) : null
    const res = syncMcpServers({
      source: args.source || 'all',
      only,
      apply: Boolean(args.apply),
      homes,
    })
    emit(res, asJson, (r) => {
      console.log(`[${r.mode}] MCP Server Sync (source=${r.source})`)
      console.log(
        `  Discovered: Claude=[${r.discovered.claude.join(', ')}], Antigravity=[${r.discovered.antigravity.join(', ')}], Codex=[${r.discovered.codex.join(', ')}]`,
      )
      console.log(`  + Add to Claude Code: ${r.addToClaude.join(', ') || '(none)'}`)
      console.log(`  + Add to Antigravity: ${r.addToAntigravity.join(', ') || '(none)'}`)
      console.log(`  + Add to Codex:       ${r.addToCodex.join(', ') || '(none)'}`)
      if (r.backups.length) console.log(`  Backups: ${r.backups.join(', ')}`)
      if (r.mode === 'dry-run' && (r.addToClaude.length || r.addToAntigravity.length || r.addToCodex.length)) {
        console.log('  Run with --apply to sync MCP definitions with automatic backups.')
      }
    })
    return
  }

  if (cmd === 'workflow') {
    const sub = args._[1] || 'list'
    if (sub === 'list') {
      const cat = listWorkflowCatalog(homes)
      emit(cat, asJson, (r) => {
        console.log(`Workflow Catalog (profile baseline: ${r.updatedAt})`)
        console.log(
          `Active providers: ${r.detectedProviders.map((p) => `${p.displayName} [${p.plan}]`).join(', ') || '(none detected)'}`,
        )
        console.log('Available goals:')
        for (const g of r.goals) {
          console.log(`  - ${g.id.padEnd(10)} (${g.stepCount} steps) ${g.title} — ${g.description}`)
        }
      })
      return
    }
    if (sub === 'suggest') {
      const goal = args.goal || args._[2] || 'feature'
      const res = suggestWorkflow({
        goal,
        projectDir: args.project,
        providersOverride: args.providers,
        plansOverride: args.plans,
        balanceQuota: !args['no-balance'],
        save: Boolean(args.save),
        homes,
      })
      emit(res, asJson, (r) => {
        console.log(`Recommended Workflow: ${r.title} (${r.goal}) [profile ${r.profileVersion}]`)
        console.log(
          `Active plans: ${r.activeProviders.map((p) => `${p.displayName} (${p.plan})`).join(' | ')}`,
        )
        console.log('')
        for (const s of r.steps) {
          console.log(`  ${s.stepNumber}. [${s.displayName}] ${s.title}`)
          console.log(`     Why: ${s.reason}`)
          if (s.alternatives.length) console.log(`     Backup: ${s.alternatives.join(', ')}`)
        }
        if (r.savedFile) console.log(`\nSaved playbook: ${r.savedFile}`)
      })
      return
    }
    throw new Error(`Unknown workflow subcommand "${sub}". Use "workflow list" or "workflow suggest".`)
  }

  if (cmd === 'daemon') {
    const action = args._[1] || 'status'
    let res
    if (action === 'on' || action === 'enable') {
      res = enableDaemon({ intervalMinutes: Number(args.interval || 10), homes })
    } else if (action === 'off' || action === 'disable') {
      res = disableDaemon()
    } else {
      res = daemonStatus({ homes })
    }
    emit(res, asJson, (r) => {
      console.log(JSON.stringify(r, null, 2))
    })
    return
  }

  throw new Error(`Unknown command: "${cmd}". Run "t3-wiskisync --help" for usage.`)
}

main().catch((err) => {
  const msg = String(err?.message || err)
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: msg }, null, 2))
  } else {
    console.error(`Error: ${msg}`)
  }
  process.exit(1)
})
