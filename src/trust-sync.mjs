import fs from 'node:fs'
import path from 'node:path'
import { loadOrcaProjects } from './orca.mjs'
import { loadT3Projects } from './providers.mjs'
import { backupFile, defaultHomes, displayPath, normPath, safeStat } from './utils.mjs'

function unquoteTomlKey(raw) {
  const s = raw.trim()
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1).replace(/\\\\/g, '\\')
    }
  }
  return s
}

function tomlProjectKey(dirPath) {
  if (!dirPath.includes("'")) return `'${dirPath}'`
  return JSON.stringify(dirPath)
}

export function readClaudeTrustedFolders(claudeJsonPath) {
  if (!safeStat(claudeJsonPath)?.isFile()) return []
  try {
    const data = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'))
    const projects = data?.projects
    if (!projects || typeof projects !== 'object') return []
    const out = []
    for (const [dir, cfg] of Object.entries(projects)) {
      if (cfg && typeof cfg === 'object' && cfg.hasTrustDialogAccepted === true) {
        out.push(displayPath(dir))
      }
    }
    return out
  } catch {
    return []
  }
}

export function readCodexTrustedFolders(codexTomlPath) {
  if (!safeStat(codexTomlPath)?.isFile()) return []
  const lines = fs.readFileSync(codexTomlPath, 'utf8').split(/\r?\n/)
  const out = []
  let currentProject = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      const m = /^\[projects\.(.+)\]$/.exec(line)
      currentProject = m?.[1] ? displayPath(unquoteTomlKey(m[1])) : null
      continue
    }
    if (currentProject && /^trust_level\s*=\s*["']trusted["']/.test(line)) {
      out.push(currentProject)
    }
  }
  return out
}

export function syncTrustedFolders({
  extraDirs = [],
  includeMissing = false,
  apply = false,
  homes = defaultHomes(),
} = {}) {
  const t3Projects = loadT3Projects(homes)
  const t3Folders = []
  for (const p of t3Projects) {
    if (p.workspaceRoot) t3Folders.push(p.workspaceRoot)
    for (const extra of p.trackedFolders || []) t3Folders.push(extra)
  }

  const orcaProjects = loadOrcaProjects({ homes })
  const orcaFolders = []
  for (const p of orcaProjects) {
    for (const dir of p.allCwds || [p.workspaceRoot]) {
      if (dir) orcaFolders.push(dir)
    }
  }

  const claudeFolders = readClaudeTrustedFolders(homes.claudeJson)
  const codexTomlPath = path.join(homes.codex, 'config.toml')
  const codexFolders = readCodexTrustedFolders(codexTomlPath)

  const unionMap = new Map()
  const consider = (dir) => {
    if (!dir) return
    const resolved = displayPath(path.resolve(dir))
    const key = normPath(resolved)
    if (!key || unionMap.has(key)) return
    if (!includeMissing && !safeStat(resolved)?.isDirectory()) return
    unionMap.set(key, resolved)
  }

  for (const d of [...t3Folders, ...orcaFolders, ...claudeFolders, ...codexFolders, ...extraDirs]) {
    consider(d)
  }

  const claudeSet = new Set(claudeFolders.map(normPath))
  const codexSet = new Set(codexFolders.map(normPath))

  const addToClaude = []
  const addToCodex = []
  for (const [key, dir] of unionMap.entries()) {
    if (!claudeSet.has(key)) addToClaude.push(dir)
    if (!codexSet.has(key)) addToCodex.push(dir)
  }

  const backups = []
  if (apply) {
    const backupDir = path.join(homes.wiskisync, 'backups')

    if (addToClaude.length > 0) {
      let data = {}
      if (safeStat(homes.claudeJson)?.isFile()) {
        backups.push(backupFile(homes.claudeJson, backupDir))
        data = JSON.parse(fs.readFileSync(homes.claudeJson, 'utf8'))
      }
      if (!data.projects || typeof data.projects !== 'object') data.projects = {}
      for (const dir of addToClaude) {
        const existingKey = Object.keys(data.projects).find((k) => normPath(k) === normPath(dir))
        const targetKey = existingKey || dir
        const prev =
          data.projects[targetKey] && typeof data.projects[targetKey] === 'object'
            ? data.projects[targetKey]
            : {}
        data.projects[targetKey] = { ...prev, hasTrustDialogAccepted: true }
      }
      fs.mkdirSync(path.dirname(homes.claudeJson), { recursive: true })
      fs.writeFileSync(homes.claudeJson, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
    }

    if (addToCodex.length > 0) {
      let existing = ''
      if (safeStat(codexTomlPath)?.isFile()) {
        backups.push(backupFile(codexTomlPath, backupDir))
        existing = fs.readFileSync(codexTomlPath, 'utf8')
      }
      const blocks = addToCodex.map(
        (dir) => `[projects.${tomlProjectKey(dir)}]\ntrust_level = "trusted"`,
      )
      const prefix = existing.trim().length > 0 ? `${existing.trimEnd()}\n\n` : ''
      fs.mkdirSync(path.dirname(codexTomlPath), { recursive: true })
      fs.writeFileSync(codexTomlPath, `${prefix}${blocks.join('\n\n')}\n`, 'utf8')
    }
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    totals: {
      t3: t3Folders.length,
      claude: claudeFolders.length,
      codex: codexFolders.length,
      unified: unionMap.size,
    },
    addToClaude,
    addToCodex,
    backups: backups.filter(Boolean),
  }
}
