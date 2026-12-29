import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function safeStat(targetPath) {
  try {
    return fs.statSync(targetPath)
  } catch {
    return undefined
  }
}

export function normPath(input) {
  if (!input || typeof input !== 'string') return ''
  let s = input.trim()
  if (s.startsWith('\\\\?\\')) s = s.slice(4)
  s = path.normalize(s)
  if (process.platform === 'win32') {
    s = s.replace(/\//g, '\\').toLowerCase()
  }
  if (s.length > 3 && (s.endsWith('\\') || s.endsWith('/'))) {
    s = s.slice(0, -1)
  }
  return s
}

export function displayPath(input) {
  if (!input || typeof input !== 'string') return ''
  let s = input.trim()
  if (s.startsWith('\\\\?\\')) s = s.slice(4)
  return path.normalize(s)
}

export function uriToPath(uri) {
  if (!uri || typeof uri !== 'string') return ''
  if (!uri.startsWith('file://')) return uri
  try {
    let decoded = decodeURIComponent(uri.replace(/^file:\/\//, ''))
    if (/^\/[a-zA-Z]:/.test(decoded)) decoded = decoded.slice(1)
    return path.normalize(decoded)
  } catch {
    return uri
  }
}

export function cleanText(text, maxLen = 220) {
  if (!text) return ''
  const cleaned = String(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}...`
}

export function isNoisePrompt(raw, cleaned) {
  if (!cleaned) return true
  const r = String(raw || '')
  const low = cleaned.toLowerCase()
  if (
    r.includes('<environment_context>') ||
    r.includes('<system-reminder>') ||
    r.includes('<permissions instructions>') ||
    r.includes('<CONTEXT_SUMMARY>')
  ) {
    return true
  }
  if (
    cleaned.startsWith('# AGENTS.md') ||
    cleaned.startsWith('C:\\') ||
    low.startsWith('[request interrupted') ||
    low.startsWith('the note below was written by the coordinator')
  ) {
    return true
  }
  return false
}

export function readHeadTailLines(filePath, headBytes = 96 * 1024, tailBytes = 220 * 1024) {
  const info = safeStat(filePath)
  if (!info?.isFile()) return { head: [], tail: [], size: 0 }
  const size = info.size
  const fd = fs.openSync(filePath, 'r')
  try {
    const headLen = Math.min(size, headBytes)
    const headBuf = Buffer.allocUnsafe(headLen)
    fs.readSync(fd, headBuf, 0, headLen, 0)
    const head = headBuf.toString('utf8').split(/\r?\n/)

    let tail = head
    if (size > headBytes) {
      const start = Math.max(0, size - tailBytes)
      const tailLen = size - start
      const tailBuf = Buffer.allocUnsafe(tailLen)
      fs.readSync(fd, tailBuf, 0, tailLen, start)
      const split = tailBuf.toString('utf8').split(/\r?\n/)
      tail = split.length > 1 ? split.slice(1) : split
    }
    return { head, tail, size }
  } finally {
    fs.closeSync(fd)
  }
}

export function backupFile(filePath, backupDir) {
  if (!safeStat(filePath)?.isFile()) return null
  const dir = backupDir || path.join(os.homedir(), '.t3-wiskisync', 'backups')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = path.basename(filePath)
  const dest = path.join(dir, `${base}.${stamp}.bak`)
  fs.copyFileSync(filePath, dest)
  return dest
}

export function ensureGitExcluded(repoDir, entries) {
  const gitPath = path.join(repoDir, '.git')
  const info = safeStat(gitPath)
  if (!info) return { excluded: false, reason: 'not-git-repo' }

  let gitDir = gitPath
  if (info.isFile()) {
    const content = fs.readFileSync(gitPath, 'utf8')
    const match = /^gitdir:\s*(.+)$/im.exec(content)
    if (!match?.[1]) return { excluded: false, reason: 'invalid-gitfile' }
    gitDir = path.resolve(repoDir, match[1].trim())
  }

  const excludeFile = path.join(gitDir, 'info', 'exclude')
  fs.mkdirSync(path.dirname(excludeFile), { recursive: true })
  const existing = safeStat(excludeFile)?.isFile() ? fs.readFileSync(excludeFile, 'utf8') : ''
  const existingLines = new Set(existing.split(/\r?\n/).map((l) => l.trim()))
  const toAdd = entries.filter((entry) => !existingLines.has(entry.trim()))
  if (toAdd.length === 0) return { excluded: true, added: [] }

  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''
  fs.writeFileSync(excludeFile, `${existing}${prefix}${toAdd.join('\n')}\n`, 'utf8')
  return { excluded: true, added: toAdd }
}

export function acquireLock(lockFile, staleSeconds = 300) {
  const info = safeStat(lockFile)
  if (info?.isFile()) {
    const ageSeconds = (Date.now() - info.mtimeMs) / 1000
    if (ageSeconds < staleSeconds) return false
    try {
      fs.unlinkSync(lockFile)
    } catch {
      return false
    }
  }
  try {
    fs.mkdirSync(path.dirname(lockFile), { recursive: true })
    fs.writeFileSync(lockFile, `${process.pid} ${new Date().toISOString()}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    })
    return true
  } catch {
    return false
  }
}

export function releaseLock(lockFile) {
  try {
    fs.unlinkSync(lockFile)
  } catch {}
}

export function appendRollingLog(logFile, line, maxLines = 150) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const existing = safeStat(logFile)?.isFile()
      ? fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean)
      : []
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19)
    existing.push(`[${stamp}] ${line}`)
    fs.writeFileSync(logFile, `${existing.slice(-maxLines).join('\n')}\n`, 'utf8')
  } catch {}
}

export function redactValue(key, value) {
  if (typeof value !== 'string') return value
  const sensitiveKey = /(token|secret|password|key|auth|bearer|cookie|credential)/i.test(
    String(key || ''),
  )
  const sensitiveVal = /^(Bearer\s+|gh[pousr]_|sk-|xox[baprs]-|AIza)/i.test(value.trim())
  if (sensitiveKey || sensitiveVal) {
    if (value.length <= 8) return '***REDACTED***'
    return `${value.slice(0, 4)}...***REDACTED***`
  }
  return value
}

export function redactObject(obj) {
  if (Array.isArray(obj)) return obj.map((v) => redactObject(v))
  if (!obj || typeof obj !== 'object') return obj
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === 'string' ? redactValue(k, v) : redactObject(v)
  }
  return out
}

export function defaultHomes(overrides = {}) {
  const home = overrides.home || os.homedir()
  return {
    home,
    t3: overrides.t3 || process.env.T3CODE_HOME || path.join(home, '.t3'),
    claude: overrides.claude || process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),
    claudeJson: overrides.claudeJson || path.join(home, '.claude.json'),
    codex: overrides.codex || process.env.CODEX_HOME || path.join(home, '.codex'),
    gemini: overrides.gemini || path.join(home, '.gemini'),
    wiskisync: overrides.wiskisync || path.join(home, '.t3-wiskisync'),
  }
}
