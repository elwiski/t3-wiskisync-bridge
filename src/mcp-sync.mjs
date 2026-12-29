import fs from 'node:fs'
import path from 'node:path'
import { backupFile, defaultHomes, redactObject, safeStat } from './utils.mjs'

function parseTomlValue(raw) {
  const s = raw.trim()
  if (s === 'true') return true
  if (s === 'false') return false
  if (/^-?\d+$/.test(s)) return Number(s)
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      return JSON.parse(s)
    } catch {
      return s
        .slice(1, -1)
        .split(',')
        .map((x) => parseTomlValue(x))
        .filter((x) => x !== '')
    }
  }
  return s
}

function unquoteKey(raw) {
  const s = raw.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1)
  }
  return s
}

function formatTomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key)
}

function formatTomlValue(val) {
  if (Array.isArray(val)) return `[${val.map((v) => JSON.stringify(String(v))).join(', ')}]`
  if (typeof val === 'boolean' || typeof val === 'number') return String(val)
  return JSON.stringify(String(val))
}

function normalizeServer(name, raw) {
  if (!raw || typeof raw !== 'object') return null
  const url = raw.url || raw.serverUrl || null
  if (typeof url === 'string' && url.trim()) {
    const headers =
      raw.headers && typeof raw.headers === 'object'
        ? { ...raw.headers }
        : raw.http_headers && typeof raw.http_headers === 'object'
          ? { ...raw.http_headers }
          : {}
    return {
      name,
      transport: raw.type === 'sse' ? 'sse' : 'http',
      url: url.trim(),
      headers,
    }
  }
  if (typeof raw.command === 'string' && raw.command.trim()) {
    return {
      name,
      transport: 'stdio',
      command: raw.command.trim(),
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
      env: raw.env && typeof raw.env === 'object' ? { ...raw.env } : {},
    }
  }
  return null
}

export function readClaudeMcps(claudeJsonPath) {
  if (!safeStat(claudeJsonPath)?.isFile()) return {}
  try {
    const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'))
    const out = {}
    for (const [name, cfg] of Object.entries(data?.mcpServers || {})) {
      const norm = normalizeServer(name, cfg)
      if (norm) out[name] = norm
    }
    return out
  } catch {
    return {}
  }
}

export function readAntigravityMcps(agyMcpPath) {
  if (!safeStat(agyMcpPath)?.isFile()) return {}
  try {
    const data = JSON.parse(fs.readFileSync(agyMcpPath, 'utf8'))
    const out = {}
    for (const [name, cfg] of Object.entries(data?.mcpServers || {})) {
      const norm = normalizeServer(name, cfg)
      if (norm) out[name] = norm
    }
    return out
  } catch {
    return {}
  }
}

export function readCodexMcps(codexTomlPath) {
  if (!safeStat(codexTomlPath)?.isFile()) return {}
  const lines = fs.readFileSync(codexTomlPath, 'utf8').split(/\r?\n/)
  const rawServers = {}
  let current = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      const sub = /^\[mcp_servers\.([^\].]+)\.(env|http_headers)\]$/.exec(line)
      if (sub) {
        const name = unquoteKey(sub[1])
        rawServers[name] = rawServers[name] || {}
        rawServers[name][sub[2]] = rawServers[name][sub[2]] || {}
        current = { name, sub: sub[2] }
        continue
      }
      const main = /^\[mcp_servers\.([^\].]+)\]$/.exec(line)
      if (main) {
        const name = unquoteKey(main[1])
        rawServers[name] = rawServers[name] || {}
        current = { name, sub: null }
        continue
      }
      current = null
      continue
    }

    if (!current) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const k = unquoteKey(line.slice(0, eq))
    const v = parseTomlValue(line.slice(eq + 1))
    if (current.sub) {
      rawServers[current.name][current.sub][k] = v
    } else {
      rawServers[current.name][k] = v
    }
  }

  const out = {}
  for (const [name, cfg] of Object.entries(rawServers)) {
    const norm = normalizeServer(name, cfg)
    if (norm) out[name] = norm
  }
  return out
}

export function toClaudeMcpConfig(server) {
  if (server.transport === 'stdio') {
    const out = { command: server.command, args: server.args || [] }
    if (server.env && Object.keys(server.env).length > 0) out.env = server.env
    return out
  }
  const out = { type: server.transport === 'sse' ? 'sse' : 'http', url: server.url }
  if (server.headers && Object.keys(server.headers).length > 0) out.headers = server.headers
  return out
}

export function toAntigravityMcpConfig(server) {
  if (server.transport === 'stdio') {
    const out = { command: server.command, args: server.args || [] }
    if (server.env && Object.keys(server.env).length > 0) out.env = server.env
    return out
  }
  const out = { serverUrl: server.url }
  if (server.headers && Object.keys(server.headers).length > 0) out.headers = server.headers
  return out
}

export function toCodexTomlBlock(server) {
  const key = formatTomlKey(server.name)
  const lines = [`[mcp_servers.${key}]`]
  if (server.transport === 'stdio') {
    lines.push(`command = ${formatTomlValue(server.command)}`)
    if (server.args?.length) lines.push(`args = ${formatTomlValue(server.args)}`)
    if (server.env && Object.keys(server.env).length > 0) {
      lines.push('', `[mcp_servers.${key}.env]`)
      for (const [ek, ev] of Object.entries(server.env)) {
        lines.push(`${formatTomlKey(ek)} = ${formatTomlValue(ev)}`)
      }
    }
  } else {
    lines.push(`url = ${formatTomlValue(server.url)}`)
    if (server.headers && Object.keys(server.headers).length > 0) {
      lines.push('', `[mcp_servers.${key}.http_headers]`)
      for (const [hk, hv] of Object.entries(server.headers)) {
        lines.push(`${formatTomlKey(hk)} = ${formatTomlValue(hv)}`)
      }
    }
  }
  return lines.join('\n')
}

export function syncMcpServers({
  source = 'all',
  only = null,
  apply = false,
  homes = defaultHomes(),
} = {}) {
  const agyMcpPath = path.join(homes.gemini, 'config', 'mcp_config.json')
  const codexTomlPath = path.join(homes.codex, 'config.toml')

  const claude = readClaudeMcps(homes.claudeJson)
  const antigravity = readAntigravityMcps(agyMcpPath)
  const codex = readCodexMcps(codexTomlPath)

  const catalog = {}
  const mergeFrom = (map) => {
    for (const [name, srv] of Object.entries(map)) {
      if (!catalog[name]) catalog[name] = srv
    }
  }

  if (source === 'claude') mergeFrom(claude)
  else if (source === 'antigravity') mergeFrom(antigravity)
  else if (source === 'codex') mergeFrom(codex)
  else {
    mergeFrom(claude)
    mergeFrom(antigravity)
    mergeFrom(codex)
  }

  const filterSet = Array.isArray(only) && only.length > 0 ? new Set(only) : null
  const selectedNames = Object.keys(catalog).filter((n) => !filterSet || filterSet.has(n))

  const addToClaude = selectedNames.filter((n) => !claude[n])
  const addToAntigravity = selectedNames.filter((n) => !antigravity[n])
  const addToCodex = selectedNames.filter((n) => !codex[n])

  const backups = []
  if (apply) {
    const backupDir = path.join(homes.wiskisync, 'backups')

    if (addToClaude.length > 0) {
      let data = {}
      if (safeStat(homes.claudeJson)?.isFile()) {
        backups.push(backupFile(homes.claudeJson, backupDir))
        data = JSON.parse(fs.readFileSync(homes.claudeJson, 'utf8'))
      }
      if (!data.mcpServers || typeof data.mcpServers !== 'object') data.mcpServers = {}
      for (const name of addToClaude) {
        data.mcpServers[name] = toClaudeMcpConfig(catalog[name])
      }
      fs.mkdirSync(path.dirname(homes.claudeJson), { recursive: true })
      fs.writeFileSync(homes.claudeJson, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    }

    if (addToAntigravity.length > 0) {
      let data = {}
      if (safeStat(agyMcpPath)?.isFile()) {
        backups.push(backupFile(agyMcpPath, backupDir))
        data = JSON.parse(fs.readFileSync(agyMcpPath, 'utf8'))
      }
      if (!data.mcpServers || typeof data.mcpServers !== 'object') data.mcpServers = {}
      for (const name of addToAntigravity) {
        data.mcpServers[name] = toAntigravityMcpConfig(catalog[name])
      }
      fs.mkdirSync(path.dirname(agyMcpPath), { recursive: true })
      fs.writeFileSync(agyMcpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    }

    if (addToCodex.length > 0) {
      let existing = ''
      if (safeStat(codexTomlPath)?.isFile()) {
        backups.push(backupFile(codexTomlPath, backupDir))
        existing = fs.readFileSync(codexTomlPath, 'utf8')
      }
      const blocks = addToCodex.map((name) => toCodexTomlBlock(catalog[name]))
      const prefix = existing.trim().length > 0 ? `${existing.trimEnd()}\n\n` : ''
      fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true })
      fs.writeFileSync(codexTomlPath, `${prefix}${blocks.join('\n\n')}\n`, 'utf8')
    }
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    source,
    discovered: {
      claude: Object.keys(claude),
      antigravity: Object.keys(antigravity),
      codex: Object.keys(codex),
    },
    catalog: redactObject(
      Object.fromEntries(selectedNames.map((name) => [name, catalog[name]])),
    ),
    addToClaude,
    addToAntigravity,
    addToCodex,
    backups: backups.filter(Boolean),
  }
}
