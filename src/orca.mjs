import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cleanText, defaultHomes, displayPath, normPath, safeStat } from './utils.mjs'

// Strip ANSI/VT100 terminal escape codes cleanly without mangling text
export function stripAnsi(input) {
  if (!input) return ''
  return String(input)
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
}

export function resolveOrcaDataDir({ homes = defaultHomes(), env = process.env } = {}) {
  if (homes.orca) {
    return safeStat(homes.orca)?.isDirectory() ? homes.orca : null
  }
  const home = homes.home || os.homedir()
  const isHostHome = normPath(home) === normPath(os.homedir())
  const candidates = [
    isHostHome ? env.ORCA_DATA_DIR : '',
    isHostHome && env.APPDATA ? path.join(env.APPDATA, 'orca') : '',
    path.join(home, 'AppData', 'Roaming', 'orca'),
    path.join(home, 'Library', 'Application Support', 'orca'),
    path.join(home, '.config', 'orca'),
    path.join(home, '.orca'),
  ].filter(Boolean)

  for (const dir of candidates) {
    if (
      safeStat(path.join(dir, 'orca-profile-index.json'))?.isFile() ||
      safeStat(path.join(dir, 'orchestration.db'))?.isFile() ||
      safeStat(path.join(dir, 'profiles'))?.isDirectory()
    ) {
      return dir
    }
  }
  for (const dir of candidates) {
    if (safeStat(dir)?.isDirectory()) return dir
  }
  return null
}

function listOrcaProfileDataFiles(orcaDir) {
  const files = []
  const profilesDir = path.join(orcaDir, 'profiles')
  if (!safeStat(profilesDir)?.isDirectory()) return files

  let profileIds = []
  const indexPath = path.join(orcaDir, 'orca-profile-index.json')
  if (safeStat(indexPath)?.isFile()) {
    try {
      const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
      if (Array.isArray(idx.profiles)) {
        profileIds = idx.profiles.map((p) => p?.id).filter(Boolean)
      }
      if (idx.activeProfileId && !profileIds.includes(idx.activeProfileId)) {
        profileIds.unshift(idx.activeProfileId)
      }
    } catch {}
  }

  try {
    for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !profileIds.includes(entry.name)) {
        profileIds.push(entry.name)
      }
    }
  } catch {}

  for (const id of profileIds) {
    const dataPath = path.join(profilesDir, id, 'orca-data.json')
    if (safeStat(dataPath)?.isFile()) {
      files.push({ profileId: id, dataPath })
    }
  }
  return files
}

function extractWorktreePath(worktreeKey) {
  if (!worktreeKey || typeof worktreeKey !== 'string') return ''
  const sep = worktreeKey.indexOf('::')
  const raw = sep >= 0 ? worktreeKey.slice(sep + 2) : worktreeKey
  const at = raw.indexOf('@@')
  return displayPath(at >= 0 ? raw.slice(0, at) : raw)
}

export function loadOrcaProjects({ homes = defaultHomes(), env = process.env } = {}) {
  const orcaDir = resolveOrcaDataDir({ homes, env })
  if (!orcaDir) return []

  const projects = []
  const seen = new Set()

  for (const { profileId, dataPath } of listOrcaProfileDataFiles(orcaDir)) {
    let data
    try {
      data = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
    } catch {
      continue
    }

    const worktreeMeta = data.worktreeMeta && typeof data.worktreeMeta === 'object' ? data.worktreeMeta : {}
    const repoWorktrees = new Map()
    for (const [wtKey, meta] of Object.entries(worktreeMeta)) {
      const sep = wtKey.indexOf('::')
      const repoId = sep >= 0 ? wtKey.slice(0, sep) : ''
      const wtPath = extractWorktreePath(wtKey)
      if (!wtPath) continue
      const list = repoWorktrees.get(repoId) || []
      list.push({
        key: wtKey,
        path: wtPath,
        displayName: meta?.displayName || path.basename(wtPath),
        comment: meta?.comment || '',
        linkedLinearIssue: meta?.linkedLinearIssue || null,
        linkedPR: meta?.linkedPR || null,
        lastActivityAt: meta?.lastActivityAt || null,
      })
      repoWorktrees.set(repoId, list)
    }

    const repos = Array.isArray(data.repos) ? data.repos : []
    for (const repo of repos) {
      const root = displayPath(repo?.path || '')
      if (!root) continue
      const key = normPath(root)
      if (seen.has(key)) continue
      seen.add(key)
      const wts = repoWorktrees.get(repo.id) || []
      projects.push({
        id: String(repo.id || key),
        profileId,
        title: String(repo.displayName || path.basename(root)),
        workspaceRoot: root,
        kind: repo.kind || 'git',
        worktrees: wts,
        allCwds: [root, ...wts.map((w) => w.path)],
      })
    }

    const folderWs = Array.isArray(data.folderWorkspaces) ? data.folderWorkspaces : []
    for (const fw of folderWs) {
      const root = displayPath(fw?.path || fw?.workspaceRoot || '')
      if (!root) continue
      const key = normPath(root)
      if (seen.has(key)) continue
      seen.add(key)
      projects.push({
        id: String(fw.id || key),
        profileId,
        title: String(fw.displayName || fw.name || path.basename(root)),
        workspaceRoot: root,
        kind: 'folder',
        worktrees: [],
        allCwds: [root],
      })
    }
  }

  return projects
}

function readTerminalHistoryExcerpt(orcaDir, ptyId, maxLines = 10) {
  if (!ptyId) return { meta: null, lines: [] }
  const encoded = encodeURIComponent(ptyId)
  const dir = path.join(orcaDir, 'terminal-history', encoded)
  if (!safeStat(dir)?.isDirectory()) return { meta: null, lines: [] }

  let meta = null
  const metaPath = path.join(dir, 'meta.json')
  if (safeStat(metaPath)?.isFile()) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
    } catch {}
  }

  let rawText = ''
  const ckptPath = path.join(dir, 'checkpoint.json')
  if (safeStat(ckptPath)?.isFile()) {
    try {
      const ckpt = JSON.parse(fs.readFileSync(ckptPath, 'utf8'))
      rawText = ckpt.snapshotAnsi || ckpt.snapshot || ''
    } catch {}
  }
  if (!rawText) {
    const logPath = path.join(dir, 'output.log')
    const stat = safeStat(logPath)
    if (stat?.isFile() && stat.size > 0) {
      try {
        const fd = fs.openSync(logPath, 'r')
        try {
          const readLen = Math.min(stat.size, 16 * 1024)
          const buf = Buffer.allocUnsafe(readLen)
          fs.readSync(fd, buf, 0, readLen, Math.max(0, stat.size - readLen))
          rawText = buf.toString('utf8')
        } finally {
          fs.closeSync(fd)
        }
      } catch {}
    }
  }

  const lines = stripAnsi(rawText)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(-maxLines)

  return { meta, lines }
}

function loadOrchestrationRuns(orcaDir) {
  const dbPath = path.join(orcaDir, 'orchestration.db')
  if (!safeStat(dbPath)?.isFile()) return []
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => r.name),
    )
    if (!tables.has('runs')) return []
    const runs = db.prepare('SELECT id, objective FROM runs').all()
    const archives = tables.has('worker_terminal_archives')
      ? db.prepare('SELECT dispatch_id, kind, content FROM worker_terminal_archives LIMIT 20').all()
      : []
    return { runs, archives }
  } catch {
    return { runs: [], archives: [] }
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

export function loadOrcaSessions({ homes = defaultHomes(), env = process.env, maxTurns = 8 } = {}) {
  const orcaDir = resolveOrcaDataDir({ homes, env })
  if (!orcaDir) return []

  const sessions = []
  const seen = new Set()

  for (const { profileId, dataPath } of listOrcaProfileDataFiles(orcaDir)) {
    let data
    try {
      data = JSON.parse(fs.readFileSync(dataPath, 'utf8'))
    } catch {
      continue
    }

    const worktreeMeta = data.worktreeMeta && typeof data.worktreeMeta === 'object' ? data.worktreeMeta : {}
    const tabsByWorktree =
      data.workspaceSession?.tabsByWorktree && typeof data.workspaceSession.tabsByWorktree === 'object'
        ? data.workspaceSession.tabsByWorktree
        : {}

    for (const [wtKey, tabs] of Object.entries(tabsByWorktree)) {
      if (!Array.isArray(tabs)) continue
      const wtPath = extractWorktreePath(wtKey)
      const meta = worktreeMeta[wtKey] || {}
      for (const tab of tabs) {
        const id = String(tab?.id || tab?.ptyId || '')
        if (!id || seen.has(id)) continue
        seen.add(id)

        const { meta: termMeta, lines } = readTerminalHistoryExcerpt(orcaDir, tab.ptyId, maxTurns)
        const cwd = displayPath(termMeta?.cwd || wtPath)
        if (!cwd) continue

        const createdMs = Number(tab.createdAt || 0)
        const createdAt = termMeta?.startedAt || (createdMs ? new Date(createdMs).toISOString() : '')
        const updatedAt =
          (meta.lastActivityAt ? new Date(meta.lastActivityAt).toISOString() : '') ||
          termMeta?.endedAt ||
          createdAt ||
          new Date().toISOString()

        const baseTitle =
          tab.customTitle ||
          (tab.title && !/powershell\.exe|cmd\.exe|bash|zsh/i.test(tab.title) ? tab.title : '') ||
          meta.displayName ||
          tab.defaultTitle ||
          `Orca Session (${path.basename(cwd)})`

        const turns = []
        if (meta.comment) {
          turns.push({ role: 'user', text: cleanText(`Workspace note: ${meta.comment}`, 400), timestamp: updatedAt })
        }
        if (lines.length > 0) {
          turns.push({
            role: 'assistant',
            text: cleanText(`Terminal excerpt: ${lines.join(' | ')}`, 500),
            timestamp: updatedAt,
          })
        }

        sessions.push({
          id,
          source: 'orca',
          provider: 'orca',
          providerBadge: 'Orca',
          profileId,
          cwd,
          allCwds: [cwd],
          title: cleanText(baseTitle, 140),
          createdAt: createdAt || updatedAt,
          updatedAt,
          turns,
          resumeCmd: `orca "${cwd}"`,
        })
      }
    }
  }

  // Also include orchestration.db runs if they have a meaningful non-legacy objective
  const orch = loadOrchestrationRuns(orcaDir)
  for (const run of orch.runs || []) {
    const obj = String(run.objective || '').trim()
    if (!obj || run.id === 'run_legacy_local' || /^legacy/i.test(obj)) continue
    // Orchestration runs without cwd are global; attach only if a matching project exists
    const projects = loadOrcaProjects({ homes, env })
    const defaultCwd = projects[0]?.workspaceRoot || ''
    if (!defaultCwd) continue
    sessions.push({
      id: String(run.id),
      source: 'orca',
      provider: 'orca',
      providerBadge: 'Orca (Orchestration)',
      cwd: defaultCwd,
      allCwds: [defaultCwd],
      title: cleanText(obj, 140),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      turns: [{ role: 'user', text: cleanText(obj, 400), timestamp: new Date().toISOString() }],
      resumeCmd: `orca "${defaultCwd}"`,
    })
  }

  return sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}
