import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadOrcaSessions } from './orca.mjs'
import {
  cleanText,
  defaultHomes,
  displayPath,
  isNoisePrompt,
  normPath,
  readHeadTailLines,
  safeStat,
  uriToPath,
} from './utils.mjs'

function extractContentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const item of content) {
    if (typeof item === 'string') parts.push(item)
    else if (
      item &&
      typeof item === 'object' &&
      (item.type === 'text' || item.type === 'input_text' || item.type === 'output_text') &&
      item.text
    ) {
      parts.push(String(item.text))
    }
  }
  return parts.join(' ')
}

function walkJsonlFiles(dir, out = [], { includeSubagents = false } = {}) {
  if (!safeStat(dir)?.isDirectory()) return out
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!includeSubagents && entry.name.toLowerCase() === 'subagents') continue
      walkJsonlFiles(full, out, { includeSubagents })
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      out.push(full)
    }
  }
  return out
}

export function providerBadge(provider) {
  const p = String(provider || '').toLowerCase()
  if (p.includes('codex')) return 'Codex'
  if (p.includes('claude')) return 'Claude Code'
  if (p.includes('antigravity') || p.includes('agy') || p.includes('gemini')) return 'Antigravity'
  if (p.includes('opencode')) return 'OpenCode'
  if (p.includes('t3')) return 'T3 Code'
  return provider || 'Agent'
}

export function loadT3Projects(homes = defaultHomes()) {
  const dbPath = path.join(homes.t3, 'userdata', 'statev2.sqlite')
  if (!safeStat(dbPath)?.isFile()) return []
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='projection_projects'")
      .get()
    if (!hasTable) return []
    const cols = new Set(db.prepare('PRAGMA table_info(projection_projects)').all().map((c) => c.name))
    const trackedExpr = cols.has('tracked_folders_json') ? 'tracked_folders_json' : "'[]'"
    const rows = db
      .prepare(
        `SELECT project_id, title, workspace_root, ${trackedExpr} AS tracked_folders_json
         FROM projection_projects
         WHERE deleted_at IS NULL
         ORDER BY title ASC`,
      )
      .all()
    return rows.map((row) => {
      let trackedFolders = []
      try {
        const parsed = JSON.parse(row.tracked_folders_json || '[]')
        if (Array.isArray(parsed)) trackedFolders = parsed.filter((x) => typeof x === 'string')
      } catch {}
      return {
        projectId: String(row.project_id),
        title: String(row.title || path.basename(row.workspace_root || '')),
        workspaceRoot: displayPath(row.workspace_root || ''),
        trackedFolders: trackedFolders.map(displayPath),
      }
    })
  } catch {
    return []
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

export function loadT3Threads(homes = defaultHomes()) {
  const dbPath = path.join(homes.t3, 'userdata', 'statev2.sqlite')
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

    const projectMap = new Map()
    for (const p of loadT3Projects(homes)) {
      projectMap.set(p.projectId, p)
    }

    const results = []
    if (tables.has('orchestration_v2_projection_threads')) {
      const providerMap = new Map()
      if (tables.has('orchestration_v2_projection_provider_threads')) {
        const pRows = db
          .prepare(
            `SELECT thread_id, provider, provider_session_id, provider_instance_id
             FROM orchestration_v2_projection_provider_threads
             ORDER BY updated_at DESC`,
          )
          .all()
        for (const r of pRows) {
          if (!providerMap.has(r.thread_id)) providerMap.set(r.thread_id, r)
        }
      }

      let msgStmt = null
      let msgUsesPayload = false
      if (tables.has('orchestration_v2_projection_messages')) {
        const msgCols = new Set(
          db
            .prepare('PRAGMA table_info(orchestration_v2_projection_messages)')
            .all()
            .map((c) => c.name),
        )
        if (msgCols.has('payload_json')) {
          msgUsesPayload = true
          msgStmt = db.prepare(
            `SELECT role, payload_json, created_at FROM orchestration_v2_projection_messages
             WHERE thread_id = ? ORDER BY created_at DESC LIMIT 12`,
          )
        } else if (msgCols.has('text')) {
          msgStmt = db.prepare(
            `SELECT role, text, created_at FROM orchestration_v2_projection_messages
             WHERE thread_id = ? ORDER BY created_at DESC LIMIT 12`,
          )
        }
      }

      const rows = db
        .prepare(
          `SELECT thread_id, project_id, title, default_provider, provider_instance_id, created_at, updated_at
           FROM orchestration_v2_projection_threads
           WHERE deleted_at IS NULL AND archived_at IS NULL
           ORDER BY updated_at DESC`,
        )
        .all()

      for (const r of rows) {
        const proj = projectMap.get(r.project_id)
        const pInfo = providerMap.get(r.thread_id)
        const rawProvider = pInfo?.provider || r.provider_instance_id || r.default_provider || 't3'
        let turns = []
        if (msgStmt) {
          try {
            const mRows = msgStmt.all(r.thread_id).reverse()
            turns = mRows
              .map((m) => {
                let rawText = m.text || ''
                if (msgUsesPayload && m.payload_json) {
                  try {
                    const parsed = JSON.parse(m.payload_json)
                    rawText = parsed?.text || parsed?.content || ''
                  } catch {}
                }
                return {
                  role: m.role === 'assistant' ? 'assistant' : 'user',
                  text: cleanText(rawText, 600),
                  timestamp: m.created_at || '',
                }
              })
              .filter((m) => m.text)
          } catch {}
        }
        results.push({
          id: String(r.thread_id),
          source: 't3',
          provider: String(rawProvider),
          providerSessionId: pInfo?.provider_session_id ? String(pInfo.provider_session_id) : null,
          providerBadge: `T3 / ${providerBadge(rawProvider)}`,
          syncState: 'in-t3',
          projectId: String(r.project_id),
          cwd: proj?.workspaceRoot || '',
          allCwds: proj ? [proj.workspaceRoot, ...proj.trackedFolders] : [],
          title: cleanText(r.title || 'Untitled T3 thread', 140),
          createdAt: String(r.created_at || ''),
          updatedAt: String(r.updated_at || r.created_at || ''),
          turns,
          resumeCmd: `t3 thread show ${r.thread_id}`,
        })
      }
    }
    return results
  } catch {
    return []
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

export function loadCodexSessions(homes = defaultHomes(), { maxTurns = 10 } = {}) {
  const sessionsDir = path.join(homes.codex, 'sessions')
  const indexPath = path.join(homes.codex, 'session_index.jsonl')
  const indexTitles = new Map()

  if (safeStat(indexPath)?.isFile()) {
    for (const line of fs.readFileSync(indexPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const obj = JSON.parse(line)
        if (obj.id) indexTitles.set(obj.id, obj)
      } catch {}
    }
  }

  const sessions = []
  for (const file of walkJsonlFiles(sessionsDir)) {
    try {
      const { head, tail } = readHeadTailLines(file)
      let cwd = ''
      let id = ''
      let createdAt = ''
      let firstUser = ''
      const recentTurns = []

      for (const line of head.slice(0, 80)) {
        if (!line.trim()) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        const payload = obj.payload || {}
        if (obj.type === 'session_meta') {
          cwd = payload.cwd || cwd
          id = payload.id || id
          createdAt = payload.timestamp || obj.timestamp || createdAt
        } else if (
          obj.type === 'response_item' &&
          payload.type === 'message' &&
          payload.role === 'user'
        ) {
          const raw = extractContentText(payload.content)
          const cleaned = cleanText(raw, 220)
          if (!firstUser && !isNoisePrompt(raw, cleaned)) firstUser = cleaned
        }
      }

      for (let i = tail.length - 1; i >= 0 && recentTurns.length < maxTurns; i--) {
        const line = tail[i]
        if (!line.trim()) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        const payload = obj.payload || {}
        if (obj.type === 'response_item' && payload.type === 'message') {
          const role = payload.role
          const raw = extractContentText(payload.content)
          const cleaned = cleanText(raw, 500)
          if (role === 'assistant' && cleaned) {
            if (!recentTurns.length || recentTurns[recentTurns.length - 1].role !== 'assistant') {
              recentTurns.push({ role: 'assistant', text: cleaned, timestamp: obj.timestamp || '' })
            }
          } else if (role === 'user' && !isNoisePrompt(raw, cleaned)) {
            if (!recentTurns.length || recentTurns[recentTurns.length - 1].role !== 'user') {
              recentTurns.push({ role: 'user', text: cleaned, timestamp: obj.timestamp || '' })
            }
          }
        }
      }

      if (!id) id = path.basename(file, '.jsonl')
      if (!cwd) continue
      const idx = indexTitles.get(id)
      const stat = safeStat(file)
      const updatedAt = idx?.updated_at || (stat ? new Date(stat.mtimeMs).toISOString() : createdAt)
      const title = cleanText(idx?.thread_name || firstUser || id, 140)
      sessions.push({
        id,
        source: 'codex',
        provider: 'codex',
        providerBadge: 'Codex',
        cwd: displayPath(cwd),
        allCwds: [displayPath(cwd)],
        title,
        createdAt: createdAt || updatedAt,
        updatedAt,
        turns: recentTurns.reverse(),
        filePath: file,
        resumeCmd: `codex resume ${id}`,
      })
    } catch {}
  }

  return sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function loadClaudeSessions(
  homes = defaultHomes(),
  { maxTurns = 10, includeSubagents = false } = {},
) {
  const projectsDir = path.join(homes.claude, 'projects')
  const sessions = []

  for (const file of walkJsonlFiles(projectsDir, [], { includeSubagents })) {
    try {
      const { head, tail } = readHeadTailLines(file)
      let cwd = ''
      let id = path.basename(file, '.jsonl')
      let createdAt = ''
      let customTitle = ''
      let firstUser = ''
      const recentTurns = []

      for (const line of head) {
        if (!line.trim()) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        cwd = obj.cwd || cwd
        id = obj.sessionId || id
        createdAt = obj.timestamp || createdAt
        if ((obj.type === 'custom-title' || obj.type === 'summary') && (obj.customTitle || obj.summary)) {
          customTitle = cleanText(obj.customTitle || obj.summary, 140)
        }
        if (obj.type === 'user' && obj.message && !obj.isMeta) {
          const raw = extractContentText(obj.message.content)
          const cleaned = cleanText(raw, 220)
          if (!firstUser && !isNoisePrompt(raw, cleaned)) firstUser = cleaned
        }
      }

      for (let i = tail.length - 1; i >= 0 && recentTurns.length < maxTurns; i--) {
        const line = tail[i]
        if (!line.trim()) continue
        let obj
        try {
          obj = JSON.parse(line)
        } catch {
          continue
        }
        if (
          !customTitle &&
          (obj.type === 'custom-title' || obj.type === 'summary') &&
          (obj.customTitle || obj.summary)
        ) {
          customTitle = cleanText(obj.customTitle || obj.summary, 140)
        }
        if ((obj.type === 'user' || obj.type === 'assistant') && obj.message && !obj.isMeta) {
          const role = obj.type
          const raw = extractContentText(obj.message.content)
          const cleaned = cleanText(raw, 500)
          if (role === 'assistant' && cleaned) {
            if (!recentTurns.length || recentTurns[recentTurns.length - 1].role !== 'assistant') {
              recentTurns.push({ role: 'assistant', text: cleaned, timestamp: obj.timestamp || '' })
            }
          } else if (role === 'user' && !isNoisePrompt(raw, cleaned)) {
            if (!recentTurns.length || recentTurns[recentTurns.length - 1].role !== 'user') {
              recentTurns.push({ role: 'user', text: cleaned, timestamp: obj.timestamp || '' })
            }
          }
        }
      }

      if (!cwd) continue
      const orderedTurns = recentTurns.reverse()
      const fallbackTurn = orderedTurns.find((t) => t.role === 'user')?.text || orderedTurns[0]?.text || ''
      const stat = safeStat(file)
      const updatedAt = stat ? new Date(stat.mtimeMs).toISOString() : createdAt
      sessions.push({
        id,
        source: 'claude',
        provider: 'claudeAgent',
        providerBadge: 'Claude Code',
        cwd: displayPath(cwd),
        allCwds: [displayPath(cwd)],
        title: cleanText(customTitle || firstUser || fallbackTurn || id, 140),
        createdAt: createdAt || updatedAt,
        updatedAt,
        turns: orderedTurns,
        filePath: file,
        resumeCmd: `claude --resume ${id}`,
      })
    } catch {}
  }

  return sessions.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

export function loadAntigravitySessions(homes = defaultHomes(), { includeSubagents = false } = {}) {
  const dbPath = path.join(homes.gemini, 'antigravity', 'conversation_summaries.db')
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
    if (!tables.has('conversation_summaries')) return []
    const cols = new Set(
      db
        .prepare('PRAGMA table_info(conversation_summaries)')
        .all()
        .map((c) => c.name),
    )
    const idCol = cols.has('conversation_id') ? 'conversation_id' : 'id'
    const titleCol = cols.has('title') ? 'title' : "''"
    const summaryCol = cols.has('raw_summary')
      ? 'COALESCE(NULLIF(raw_summary, \'\'), preview, \'\')'
      : cols.has('preview')
        ? 'preview'
        : cols.has('summary')
          ? 'summary'
          : "''"
    const wsCol = cols.has('workspace_uris')
      ? 'workspace_uris'
      : cols.has('workspaces')
        ? 'workspaces'
        : "''"
    const updCol = cols.has('last_modified_time')
      ? 'last_modified_time'
      : cols.has('updated_at')
        ? 'updated_at'
        : cols.has('created_at')
          ? 'created_at'
          : "''"
    const whereClause = !includeSubagents && cols.has('nesting_depth') ? 'WHERE COALESCE(nesting_depth, 0) = 0' : ''

    const rows = db
      .prepare(
        `SELECT ${idCol} AS id, ${titleCol} AS title, ${summaryCol} AS summary,
                ${wsCol} AS workspaces, ${updCol} AS updated_at
         FROM conversation_summaries
         ${whereClause}
         ORDER BY ${updCol} DESC
         LIMIT 500`,
      )
      .all()

    return rows.map((r) => {
      const cwds = []
      const rawWs = String(r.workspaces || '')
      try {
        const parsed = JSON.parse(rawWs)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const p = typeof item === 'string' ? item : item?.workspaceFolderAbsoluteUri || item?.path || ''
            if (p) cwds.push(displayPath(uriToPath(p)))
          }
        }
      } catch {
        for (const m of rawWs.matchAll(/file:\/\/\/[^\s"',\]]+/g)) {
          cwds.push(displayPath(uriToPath(m[0])))
        }
      }
      const summary = cleanText(r.summary || '', 600)
      return {
        id: String(r.id),
        source: 'antigravity',
        provider: 'antigravity',
        providerBadge: 'Antigravity',
        cwd: cwds[0] || '',
        allCwds: cwds,
        title: cleanText(r.title || summary || String(r.id), 140),
        createdAt: String(r.updated_at || ''),
        updatedAt: String(r.updated_at || ''),
        turns: summary ? [{ role: 'assistant', text: summary, timestamp: String(r.updated_at || '') }] : [],
        resumeCmd: `conversation://${r.id}`,
      }
    })
  } catch {
    return []
  } finally {
    try {
      db?.close()
    } catch {}
  }
}

export function matchesAnyRoot(session, normalizedRoots) {
  const candidates = [session.cwd, ...(session.allCwds || [])].map(normPath).filter(Boolean)
  for (const c of candidates) {
    for (const root of normalizedRoots) {
      if (c === root || c.startsWith(`${root}${path.sep}`)) return true
    }
  }
  return false
}

export function collectProjectThreads(projectRoots, homes = defaultHomes(), options = {}) {
  const normalizedRoots = projectRoots.map(normPath).filter(Boolean)
  const dedup = options.dedup !== false
  const t3Matched = loadT3Threads(homes).filter((s) => matchesAnyRoot(s, normalizedRoots))

  const importedNativeIds = new Set()
  for (const t of t3Matched) {
    if (t.providerSessionId) importedNativeIds.add(t.providerSessionId)
    const imp = /^import:[^:]+:(.+)$/.exec(t.id)?.[1]
    if (imp) importedNativeIds.add(imp)
  }

  const others = [
    ...loadCodexSessions(homes, options),
    ...loadClaudeSessions(homes, options),
    ...loadAntigravitySessions(homes, options),
    ...loadOrcaSessions({ homes, ...options }),
  ]
    .filter((s) => matchesAnyRoot(s, normalizedRoots))
    .filter((s) => !(dedup && importedNativeIds.has(s.id)))
    .map((s) => ({
      ...s,
      syncState: importedNativeIds.has(s.id) ? 'synced' : 'local-only',
    }))

  const matched = [...t3Matched, ...others].sort((a, b) =>
    String(b.updatedAt).localeCompare(String(a.updatedAt)),
  )

  const counters = { t3: 0, codex: 0, claude: 0, antigravity: 0, orca: 0 }
  return matched.map((item, idx) => {
    counters[item.source] = (counters[item.source] || 0) + 1
    const prefix = item.source === 'antigravity' ? 'agy' : item.source
    return {
      ...item,
      index: idx + 1,
      ref: `${prefix}:${counters[item.source]}`,
    }
  })
}
