import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { deliverHandoff, detectWorkbenches, normalizeTargetName, pickAutoTarget } from './connectors.mjs'
import { selectThreads } from './merge.mjs'
import { collectProjectThreads } from './providers.mjs'
import { cleanText, defaultHomes, displayPath, ensureGitExcluded } from './utils.mjs'

function safeGitSnapshot(projectDir) {
  try {
    const branch = execFileSync('git', ['-C', projectDir, 'branch', '--show-current'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim()
    const status = execFileSync('git', ['-C', projectDir, 'status', '--short'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 12)
    const recentCommits = execFileSync('git', ['-C', projectDir, 'log', '--oneline', '-n', '5'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    })
      .split(/\r?\n/)
      .filter(Boolean)
    return { isGit: true, branch: branch || '(detached)', status, recentCommits }
  } catch {
    return { isGit: false, branch: null, status: [], recentCommits: [] }
  }
}

export function filterThreadsBySource(threads, fromSpec) {
  if (!fromSpec || String(fromSpec).toLowerCase() === 'all') return [...threads]
  const raw = String(fromSpec).trim()
  const tokens = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

  // Check if tokens are source names (codex, claude, antigravity, agy, t3, opencode)
  const sourceAliases = {
    codex: (t) => t.source === 'codex' || String(t.provider).toLowerCase().includes('codex'),
    claude: (t) => t.source === 'claude' || String(t.provider).toLowerCase().includes('claude'),
    'claude-code': (t) => t.source === 'claude' || String(t.provider).toLowerCase().includes('claude'),
    antigravity: (t) =>
      t.source === 'antigravity' || String(t.provider).toLowerCase().includes('antigravity'),
    agy: (t) =>
      t.source === 'antigravity' || String(t.provider).toLowerCase().includes('antigravity'),
    t3: (t) => t.source === 't3',
    orca: (t) => t.source === 'orca',
    opencode: (t) => String(t.provider).toLowerCase().includes('opencode'),
  }

  const allAreSources = tokens.every((tok) => Object.hasOwn(sourceAliases, tok))
  if (allAreSources) {
    return threads.filter((t) => tokens.some((tok) => sourceAliases[tok](t)))
  }

  // Otherwise treat as thread selector (e.g. "codex:1,agy:1" or "1,2")
  return selectThreads(threads, raw)
}

export function buildLayer1Brief({
  projectTitle,
  projectDir,
  fromLabel,
  targetLabel,
  selectedThreads,
  archiveRelPath,
  gitSnapshot,
  recentTurnsPerThread = 4,
}) {
  const chronological = [...selectedThreads].sort((a, b) =>
    String(a.updatedAt || a.createdAt || '').localeCompare(String(b.updatedAt || b.createdAt || '')),
  )

  const lines = [
    `# Shift Handoff (Layer 1 · Compact): ${projectTitle}`,
    '',
    `- **Route:** \`${fromLabel}\` -> \`${targetLabel}\``,
    `- **Workspace:** \`${projectDir}\``,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Layer 2 Full Archive:** \`${archiveRelPath}\` *(open only if you need older details)*`,
    '',
  ]

  if (gitSnapshot?.isGit) {
    lines.push('## Workspace Git Snapshot', '')
    lines.push(`- **Branch:** \`${gitSnapshot.branch}\``)
    if (gitSnapshot.status.length > 0) {
      lines.push(`- **Working tree (${gitSnapshot.status.length} file(s)):**`)
      for (const s of gitSnapshot.status.slice(0, 8)) lines.push(`  - \`${s}\``)
    } else {
      lines.push('- **Working tree:** clean')
    }
    if (gitSnapshot.recentCommits.length > 0) {
      lines.push('- **Recent commits:**')
      for (const c of gitSnapshot.recentCommits.slice(0, 3)) lines.push(`  - \`${c}\``)
    }
    lines.push('')
  }

  lines.push(
    '## Included Conversations',
    '',
    '| # | Source | Title | Updated |',
    '| --- | --- | --- | --- |',
  )
  chronological.forEach((t, i) => {
    const safeTitle = String(t.title || 'Untitled').replace(/\|/g, '/')
    const updated = String(t.updatedAt || '').slice(0, 16).replace('T', ' ')
    lines.push(`| ${i + 1} | ${t.providerBadge} (\`${t.ref}\`) | ${safeTitle} | ${updated} |`)
  })
  lines.push('')

  lines.push('## Latest Key Turns (High-Signal Excerpt)', '')
  for (const t of chronological.slice(-5)) {
    lines.push(`### [${t.providerBadge}] ${t.title}`)
    const recent = (t.turns || []).slice(-recentTurnsPerThread)
    if (recent.length === 0) {
      lines.push('- _No turn excerpt captured; inspect Layer 2 archive if needed._')
    } else {
      for (const turn of recent) {
        const who = turn.role === 'assistant' ? `**${t.providerBadge}**` : '**User**'
        lines.push(`- ${who}: ${cleanText(turn.text, 240)}`)
      }
    }
    lines.push('')
  }

  lines.push(
    '## Continuation Instructions',
    '',
    `You are taking over from ${fromLabel}. Respect decisions made above, avoid re-doing completed work, and consult \`${archiveRelPath}\` only if you need historical context beyond this compact brief.`,
    '',
  )
  return lines.join('\n')
}

export function buildLayer2Archive({ projectTitle, projectDir, selectedThreads, maxTurnsPerThread = 40 }) {
  const chronological = [...selectedThreads].sort((a, b) =>
    String(a.createdAt || a.updatedAt || '').localeCompare(String(b.createdAt || b.updatedAt || '')),
  )

  const lines = [
    `# Full Canonical Archive (Layer 2): ${projectTitle}`,
    '',
    `Generated by \`wiskisync\` (t3-wiskisync-bridge) on ${new Date().toISOString()}.`,
    `Workspace: \`${projectDir}\``,
    '',
  ]

  chronological.forEach((t, i) => {
    lines.push(`## ${i + 1}. [${t.providerBadge}] ${t.title}`)
    lines.push('')
    lines.push(`- **Ref:** \`${t.ref}\` | **ID:** \`${t.id}\``)
    lines.push(`- **Updated:** ${t.updatedAt || 'unknown'}`)
    if (t.resumeCmd) lines.push(`- **Original resume:** \`${t.resumeCmd}\``)
    lines.push('')
    const turns = (t.turns || []).slice(-maxTurnsPerThread)
    if (turns.length === 0) {
      lines.push('_No transcript turns available._', '')
    } else {
      for (const turn of turns) {
        const who = turn.role === 'assistant' ? `**${t.providerBadge}**` : '**User**'
        lines.push(`- ${who}: ${turn.text}`)
      }
      lines.push('')
    }
  })

  const canonicalJson = {
    schema: 'wiskisync.handoff.v1',
    generatedAt: new Date().toISOString(),
    projectTitle,
    projectDir,
    threads: chronological.map((t) => ({
      ref: t.ref,
      source: t.source,
      provider: t.provider,
      providerBadge: t.providerBadge,
      id: t.id,
      title: t.title,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      resumeCmd: t.resumeCmd,
      turns: (t.turns || []).slice(-maxTurnsPerThread),
    })),
  }

  return { markdown: lines.join('\n'), canonicalJson }
}

export async function runHandoff({
  projectDir,
  extraDirs = [],
  from = 'all',
  to = 'auto',
  title,
  provider,
  model,
  projectId,
  recentTurnsPerThread = 4,
  maxArchiveTurns = 40,
  apply = false,
  launch = false,
  homes = defaultHomes(),
  env = process.env,
  fetchFn = globalThis.fetch,
  runT3Fn,
  spawnFn,
} = {}) {
  const primaryDir = displayPath(path.resolve(projectDir || process.cwd()))
  const allDirs = [primaryDir, ...extraDirs.map((d) => displayPath(path.resolve(d)))]
  const allThreads = collectProjectThreads(allDirs, homes, { maxTurns: maxArchiveTurns })
  const selected = filterThreadsBySource(allThreads, from)

  if (selected.length === 0) {
    throw new Error(
      `No matching threads for --from "${from}" in ${primaryDir}. Run "wiskisync threads --project ." first.`,
    )
  }

  const workbenches = detectWorkbenches({ homes, env })
  const requestedTarget = normalizeTargetName(to)
  const resolvedTarget = requestedTarget === 'auto' ? pickAutoTarget(workbenches) : requestedTarget

  const projectTitle = path.basename(primaryDir)
  const uniqueSources = [...new Set(selected.map((t) => t.providerBadge))]
  const fromLabel = uniqueSources.join(' + ')
  const handoffTitle = title || `Handoff (${fromLabel} -> ${resolvedTarget}): ${projectTitle}`

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const slug = `${String(from).replace(/[^a-z0-9]+/gi, '-')}-to-${resolvedTarget}`.toLowerCase()
  const threadsDir = path.join(primaryDir, '.wiskisync', 'threads')
  const archiveFile = path.join(threadsDir, `${stamp}-${slug}.md`)
  const archiveJsonFile = path.join(threadsDir, `${stamp}-${slug}.json`)
  const briefFile = path.join(primaryDir, '.wiskisync', `handoff-latest.md`)
  const archiveRelPath = path.relative(primaryDir, archiveFile).replace(/\\/g, '/')

  const gitSnapshot = safeGitSnapshot(primaryDir)
  const brief = buildLayer1Brief({
    projectTitle,
    projectDir: primaryDir,
    fromLabel,
    targetLabel: resolvedTarget,
    selectedThreads: selected,
    archiveRelPath,
    gitSnapshot,
    recentTurnsPerThread,
  })
  const archive = buildLayer2Archive({
    projectTitle,
    projectDir: primaryDir,
    selectedThreads: selected,
    maxTurnsPerThread: maxArchiveTurns,
  })

  if (apply) {
    fs.mkdirSync(threadsDir, { recursive: true })
    fs.writeFileSync(briefFile, brief, 'utf8')
    fs.writeFileSync(archiveFile, archive.markdown, 'utf8')
    fs.writeFileSync(archiveJsonFile, `${JSON.stringify(archive.canonicalJson, null, 2)}\n`, 'utf8')
    ensureGitExcluded(primaryDir, ['.wiskisync/', '.t3-wiskisync/', 'AGENT_CONTEXT.md'])
  }

  const delivery = await deliverHandoff({
    target: resolvedTarget,
    projectDir: primaryDir,
    title: handoffTitle,
    brief,
    briefFile,
    archiveFile,
    provider,
    model,
    projectId,
    apply,
    launch,
    homes,
    env,
    fetchFn,
    ...(runT3Fn ? { runT3Fn } : {}),
    ...(spawnFn ? { spawnFn } : {}),
  })

  return {
    mode: apply ? 'apply' : 'dry-run',
    projectDir: primaryDir,
    title: handoffTitle,
    from: fromLabel,
    to: resolvedTarget,
    selectedCount: selected.length,
    selected: selected.map((t) => ({
      index: t.index,
      ref: t.ref,
      providerBadge: t.providerBadge,
      title: t.title,
      updatedAt: t.updatedAt,
    })),
    layer1: {
      file: briefFile,
      bytes: Buffer.byteLength(brief, 'utf8'),
      ...(apply ? {} : { preview: brief }),
    },
    layer2: {
      markdownFile: archiveFile,
      jsonFile: archiveJsonFile,
      bytes: Buffer.byteLength(archive.markdown, 'utf8'),
    },
    delivery,
  }
}
