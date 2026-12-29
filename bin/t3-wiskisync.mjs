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

const HELP = `wiskisync / t3-wiskisync v${PKG.version} — Universal N-to-N bridge & 2-layer handoff across agents & ADEs

Usage:
  wiskisync <command> [options]        (or t3-wiskisync <command> [options])

Commands:
  detect                          Detect installed/running agents & ADEs (T3, Antigravity, Claude, Codex, Orca...)
  handoff --from <src> --to <dst> 2-layer shift handoff (compact brief + full archive) between ANY agents/ADEs
  doctor                          Verify T3 CLI, backend, installed workbenches, trust & MCP stores
  unify <dir1> [dir2 ...]         Unify local folders into 1 T3 project + import all agents (Native + ACP)
  threads [--project <dir>]       List conversations across T3, Claude Code, Codex & Antigravity
  merge [--threads <list> | -i]   Merge selected conversations chronologically (+ --into-t3)
  sync [dir ...]                  Generate per-agent AGENT_CONTEXT.md (hidden in .git/info/exclude)
  setup-rules                     Install marked cross-agent context rules in CLAUDE.md, AGENTS.md, GEMINI.md
  uninstall-rules                 Remove marked cross-agent context rules cleanly
  trust                           Sync trusted workspace folders across T3, Claude Code & Codex
  mcp                             Sync MCP server definitions across Claude Code, Antigravity & Codex
  workflow <list|suggest|launch>  Recommend or launch quota-balanced multi-agent workflows
  tasks <list|add|move|next>      Manage unified local TASKS.md board with priority sorting & dedup
  daemon <on|off|status>          Manage background automatic sync service

Common flags:
  --apply                         Apply changes (most write commands default to safe dry-run)
  --dry-run                       Preview changes without writing files
  --launch                        Launch target CLI agent directly after writing handoff (claude/codex/opencode)
  --json                          Print machine-readable JSON output
  --version, -v                   Show CLI version
  --help, -h                      Show this help text

Examples:
  wiskisync detect
  wiskisync handoff --from codex --to antigravity --project . --apply
  wiskisync handoff --from antigravity --to codex --project . --apply
  wiskisync handoff --from all --to orca --project . --apply
  t3-wiskisync merge --project . --threads codex:1,claude:1,agy:1 --into-t3 --apply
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
      'interactive',
      'i',
      'force',
      'launch',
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
    { detectWorkbenches, pickAutoTarget },
    { runContextSync, setupGlobalRules, uninstallGlobalRules },
    { daemonStatus, disableDaemon, enableDaemon },
    { runHandoff },
    { syncMcpServers },
    { mergeThreads },
    { collectProjectThreads, loadT3Projects },
    { getT3RuntimeOrigin, getT3Version, resolveT3Command },
    { addProjectTask, loadProjectTasks, moveProjectTask, pickNextTask },
    { syncTrustedFolders },
    { unifyProject },
    { defaultHomes, displayPath },
    { launchWorkflow, listWorkflowCatalog, suggestWorkflow },
  ] = await Promise.all([
    import('../src/connectors.mjs'),
    import('../src/context-sync.mjs'),
    import('../src/daemon.mjs'),
    import('../src/handoff.mjs'),
    import('../src/mcp-sync.mjs'),
    import('../src/merge.mjs'),
    import('../src/providers.mjs'),
    import('../src/t3-launcher.mjs'),
    import('../src/tasks.mjs'),
    import('../src/trust-sync.mjs'),
    import('../src/unify.mjs'),
    import('../src/utils.mjs'),
    import('../src/workflow-advisor.mjs'),
  ])

  const homes = defaultHomes()
  const asJson = Boolean(args.json)

  if (cmd === 'detect') {
    const workbenches = detectWorkbenches({ homes })
    const recommended = pickAutoTarget(workbenches)
    emit({ version: PKG.version, recommendedTarget: recommended, workbenches }, asJson, (r) => {
      console.log(`wiskisync v${r.version} — Detected Agents & ADEs (auto target: ${r.recommendedTarget})`)
      for (const w of r.workbenches) {
        const state = w.running ? 'RUNNING' : w.installed ? 'installed' : 'not found'
        const rw = `${w.canRead ? 'R' : '-'}/${w.writeMode}`
        console.log(`  - ${w.id.padEnd(12)} ${w.name.padEnd(36)} [${state.padEnd(9)}] (${rw})`)
      }
    })
    return
  }

  if (cmd === 'handoff') {
    const projectDir = args.project || args._[1] || process.cwd()
    const res = await runHandoff({
      projectDir,
      extraDirs: args.extra || [],
      from: args.from || 'all',
      to: args.to || 'auto',
      title: args.title,
      provider: args.provider,
      model: args.model,
      projectId: args['project-id'],
      apply: Boolean(args.apply),
      launch: Boolean(args.launch),
      homes,
    })
    emit(res, asJson, (r) => {
      console.log(`[${r.mode}] 2-Layer Handoff: ${r.from} -> ${r.to} (${r.selectedCount} thread(s))`)
      console.log(`  Title:   ${r.title}`)
      for (const s of r.selected) {
        console.log(`  - #${s.index} [${s.ref}] [${s.providerBadge}] ${s.title}`)
      }
      console.log(`  Layer 1 (compact brief): ${r.layer1.file} (${r.layer1.bytes} bytes)`)
      console.log(`  Layer 2 (full archive):  ${r.layer2.markdownFile} (${r.layer2.bytes} bytes)`)
      console.log(`  Delivery (${r.delivery.method}): ${r.delivery.nextStep || r.delivery.command || 'ready'}`)
      if (r.delivery.conversationId) console.log(`  Antigravity conversationId: ${r.delivery.conversationId}`)
      if (r.delivery.threadId) console.log(`  T3 threadId: ${r.delivery.threadId}`)
      if (r.mode === 'dry-run') console.log('  Run with --apply to write Layer 1 + Layer 2 and deliver to target.')
    })
    return
  }

  if (cmd === 'doctor') {
    const workbenches = detectWorkbenches({ homes })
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
      workbenches: workbenches.filter((w) => w.installed).map((w) => ({ id: w.id, running: w.running, writeMode: w.writeMode })),
      daemon: daemon.scheduler,
    }
    emit(report, asJson, (r) => {
      console.log(`wiskisync / t3-wiskisync v${r.version} (${r.platform}, Node ${r.node})`)
      console.log(`- Workbenches:  ${r.workbenches.map((w) => `${w.id}${w.running ? '*' : ''}`).join(', ')}`)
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
    const projectDir = args.project || args._[1] || process.cwd()
    let selector = args.threads || 'all'
    if (args.interactive || args.i) {
      const projDir = displayPath(path.resolve(projectDir))
      const allDirs = [projDir, ...(args.extra || []).map((d) => displayPath(path.resolve(d)))]
      const available = collectProjectThreads(allDirs, homes, { dedup: !args['no-dedup'] })
      if (available.length === 0) {
        throw new Error(`No conversations found for ${projDir}.`)
      }
      console.log(`Available threads for ${projDir}:`)
      for (const t of available.slice(0, 25)) {
        const stamp = String(t.updatedAt || '').slice(0, 16).replace('T', ' ')
        const stateTag = t.syncState === 'local-only' ? 'local' : 'T3'
        console.log(`  #${t.index} [${t.ref}] [${t.providerBadge} | ${stateTag}] (${stamp}) ${t.title}`)
      }
      const { createInterface } = await import('node:readline/promises')
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const answer = await rl.question('\nSelect threads to merge (e.g. 1,3 or codex:1,agy:1 or all): ')
        selector = answer.trim() || 'all'
      } finally {
        rl.close()
      }
    }
    const res = mergeThreads({
      projectDir,
      extraDirs: args.extra || [],
      selector,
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
          `Active providers: ${r.detectedProviders.map((p) => `${p.displayName} [${p.plan}${p.version ? ` · ${p.version}` : ''}]`).join(', ') || '(none detected)'}`,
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
    if (sub === 'launch') {
      const goal = args.goal || args._[2] || 'feature'
      const res = launchWorkflow({
        goal,
        projectDir: args.project,
        taskTitle: args.task || null,
        threadsSelector: args.threads || null,
        providersOverride: args.providers,
        plansOverride: args.plans,
        balanceQuota: !args['no-balance'],
        apply: Boolean(args.apply),
        homes,
      })
      emit(res, asJson, (r) => {
        console.log(`[${r.mode}] Launch Workflow "${r.goal}" -> Step 1: ${r.step1.displayName}`)
        console.log(`  Thread title:   ${r.threadTitle}`)
        console.log(`  Merged threads: ${r.mergedThreadsCount}`)
        console.log(`  Bundle file:    ${r.outputFile}`)
        if (r.t3ThreadId) console.log(`  T3 thread ID:   ${r.t3ThreadId}`)
        else console.log('  Run with --apply to start Step 1 directly inside T3 Code.')
      })
      return
    }
    throw new Error(`Unknown workflow subcommand "${sub}". Use "workflow list", "workflow suggest", or "workflow launch".`)
  }

  if (cmd === 'tasks') {
    const sub = args._[1] || 'list'
    const projectDir = args.project || process.cwd()
    if (sub === 'list') {
      const res = loadProjectTasks(projectDir)
      emit(res, asJson, (r) => {
        console.log(`Tasks for ${r.projectDir} (${r.tasks.length} total, file: ${r.file}):`)
        if (r.tasks.length === 0) {
          console.log('  No tasks yet. Add one with: t3-wiskisync tasks add "My task" --priority P1')
          return
        }
        for (const t of r.tasks) {
          const agent = t.agent ? ` (@${t.agent})` : ''
          const note = t.note ? ` — ${t.note}` : ''
          console.log(`  [${t.status.padEnd(7)}] ${t.id} [${t.priority}] ${t.title}${agent}${note}`)
        }
      })
      return
    }
    if (sub === 'add') {
      const title = args.title || args._.slice(2).join(' ')
      const res = addProjectTask({
        projectDir,
        title,
        priority: args.priority || 'P1',
        agent: args.agent || null,
        note: args.note || null,
        force: Boolean(args.force),
      })
      emit(res, asJson, (r) => {
        if (!r.created) {
          console.log(`Skipped duplicate of ${r.duplicateOf.id}: "${r.duplicateOf.title}" (use --force to add anyway).`)
        } else {
          console.log(`Added ${r.task.id} [${r.task.priority}] "${r.task.title}" -> ${r.file}`)
        }
      })
      return
    }
    if (sub === 'move') {
      const id = args._[2]
      const status = args._[3]
      const res = moveProjectTask({
        projectDir,
        id,
        status,
        agent: args.agent || null,
        note: args.note || null,
      })
      emit(res, asJson, (r) => {
        console.log(`Moved ${r.task.id} -> ${r.task.status} ("${r.task.title}")`)
      })
      return
    }
    if (sub === 'next') {
      const res = pickNextTask(projectDir)
      emit(res, asJson, (r) => {
        if (!r.next) {
          console.log(`${r.reason} (${r.file})`)
          return
        }
        console.log(`Next task (${r.reason}):`)
        console.log(`  ${r.next.id} [${r.next.priority}] [${r.next.status}] ${r.next.title}`)
      })
      return
    }
    throw new Error(`Unknown tasks subcommand "${sub}". Use: list, add, move, next.`)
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
