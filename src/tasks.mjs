import fs from 'node:fs'
import path from 'node:path'
import { displayPath, safeStat } from './utils.mjs'

export const TASKS_FILENAME = 'TASKS.md'

const STATUS_TO_MARK = {
  todo: ' ',
  doing: '/',
  blocked: '!',
  done: 'x',
}

const MARK_TO_STATUS = {
  ' ': 'todo',
  '/': 'doing',
  '!': 'blocked',
  x: 'done',
  X: 'done',
}

const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }

function normalizeWords(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2),
  )
}

function similarity(a, b) {
  const wa = normalizeWords(a)
  const wb = normalizeWords(b)
  if (wa.size === 0 || wb.size === 0) return 0
  let inter = 0
  for (const w of wa) if (wb.has(w)) inter += 1
  return inter / Math.min(wa.size, wb.size)
}

export function parseTasksMarkdown(content) {
  const tasks = []
  const lines = String(content || '').split(/\r?\n/)
  const pattern =
    /^- \[([ /!xX])\]\s+(?:\*\*([A-Z]+-\d+)\*\*\s+)?(?:\[(P[0-3])\]\s+)?(.+?)(?:\s+\(@([a-zA-Z0-9_-]+)\))?(?:\s+—\s+(.+))?$/

  for (const rawLine of lines) {
    const line = rawLine.trim()
    const m = pattern.exec(line)
    if (!m) continue
    const [, mark, explicitId, explicitPriority, rawTitle, agent, note] = m
    tasks.push({
      id: explicitId || `T-${tasks.length + 1}`,
      status: MARK_TO_STATUS[mark] || 'todo',
      priority: explicitPriority || 'P2',
      title: rawTitle.trim(),
      agent: agent || null,
      note: note ? note.trim() : null,
    })
  }
  return tasks
}

export function renderTasksMarkdown(tasks, projectTitle) {
  const sortByPriority = (a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 2
    const pb = PRIORITY_RANK[b.priority] ?? 2
    if (pa !== pb) return pa - pb
    return a.id.localeCompare(b.id, undefined, { numeric: true })
  }

  const sections = [
    { key: 'doing', heading: '## In Progress' },
    { key: 'blocked', heading: '## Blocked' },
    { key: 'todo', heading: '## Todo' },
    { key: 'done', heading: '## Done' },
  ]

  const lines = [
    `# Tasks: ${projectTitle}`,
    '',
    '> Single local task board managed by `t3-wiskisync tasks` (shared across Claude Code, Codex, Antigravity, and T3 Code).',
    '',
  ]

  for (const sec of sections) {
    const items = tasks.filter((t) => t.status === sec.key).sort(sortByPriority)
    lines.push(sec.heading, '')
    if (items.length === 0) {
      lines.push('_None._', '')
      continue
    }
    for (const t of items) {
      const mark = STATUS_TO_MARK[t.status] || ' '
      const agentTag = t.agent ? ` (@${t.agent})` : ''
      const noteTag = t.note ? ` — ${t.note}` : ''
      lines.push(`- [${mark}] **${t.id}** [${t.priority}] ${t.title}${agentTag}${noteTag}`)
    }
    lines.push('')
  }

  return `${lines.join('\n').trimEnd()}\n`
}

function nextTaskId(tasks) {
  let max = 0
  for (const t of tasks) {
    const m = /^T-(\d+)$/.exec(t.id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `T-${max + 1}`
}

export function loadProjectTasks(projectDir) {
  const dir = displayPath(path.resolve(projectDir || process.cwd()))
  const file = path.join(dir, TASKS_FILENAME)
  const exists = safeStat(file)?.isFile() === true
  const tasks = exists ? parseTasksMarkdown(fs.readFileSync(file, 'utf8')) : []
  return { projectDir: dir, file, exists, tasks }
}

export function addProjectTask({
  projectDir,
  title,
  priority = 'P1',
  agent = null,
  note = null,
  force = false,
} = {}) {
  const cleanTitle = String(title || '').trim()
  if (!cleanTitle) throw new Error('Task title is required.')
  const normPriority = ['P0', 'P1', 'P2', 'P3'].includes(String(priority).toUpperCase())
    ? String(priority).toUpperCase()
    : 'P1'

  const { projectDir: dir, file, tasks } = loadProjectTasks(projectDir)
  if (!force) {
    const dup = tasks.find(
      (t) =>
        t.status !== 'done' &&
        (t.title.toLowerCase() === cleanTitle.toLowerCase() || similarity(t.title, cleanTitle) >= 0.75),
    )
    if (dup) {
      return {
        created: false,
        duplicateOf: dup,
        file,
        tasks,
      }
    }
  }

  const task = {
    id: nextTaskId(tasks),
    status: 'todo',
    priority: normPriority,
    title: cleanTitle,
    agent: agent || null,
    note: note || null,
  }
  tasks.push(task)
  fs.writeFileSync(file, renderTasksMarkdown(tasks, path.basename(dir)), 'utf8')
  return { created: true, task, file, tasks }
}

export function moveProjectTask({ projectDir, id, status, agent = null, note = null } = {}) {
  const normStatus = String(status || '').toLowerCase()
  if (!STATUS_TO_MARK[normStatus]) {
    throw new Error(`Invalid status "${status}". Use: todo, doing, blocked, done.`)
  }
  const { projectDir: dir, file, tasks } = loadProjectTasks(projectDir)
  const target = tasks.find((t) => t.id.toLowerCase() === String(id || '').toLowerCase())
  if (!target) {
    throw new Error(`Task "${id}" not found in ${file}.`)
  }
  target.status = normStatus
  if (agent) target.agent = agent
  if (note) target.note = note
  fs.writeFileSync(file, renderTasksMarkdown(tasks, path.basename(dir)), 'utf8')
  return { updated: true, task: target, file, tasks }
}

export function pickNextTask(projectDir) {
  const { projectDir: dir, file, tasks } = loadProjectTasks(projectDir)
  const doing = tasks.filter((t) => t.status === 'doing')
  if (doing.length > 0) {
    return { projectDir: dir, file, next: doing[0], reason: 'Resume in-progress task' }
  }
  const todo = tasks
    .filter((t) => t.status === 'todo')
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2))
  if (todo.length > 0) {
    return { projectDir: dir, file, next: todo[0], reason: `Highest-priority pending task (${todo[0].priority})` }
  }
  const blocked = tasks.filter((t) => t.status === 'blocked')
  if (blocked.length > 0) {
    return { projectDir: dir, file, next: blocked[0], reason: 'Only blocked tasks remain' }
  }
  return { projectDir: dir, file, next: null, reason: 'All tasks are complete' }
}
