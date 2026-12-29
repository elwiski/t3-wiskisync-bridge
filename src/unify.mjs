import path from 'node:path'
import { collectProjectThreads, loadT3Projects } from './providers.mjs'
import { runT3Cli } from './t3-launcher.mjs'
import { T3BridgeClient } from './t3-rpc.mjs'
import { defaultHomes, displayPath, normPath, safeStat } from './utils.mjs'

/**
 * Unify one or more local folders into a single T3 Code project using official
 * `t3 project add --track`, then import native (Codex, Claude Code) and ACP
 * (Antigravity, OpenCode) threads while keeping each conversation tagged by agent.
 */
export async function unifyProject({
  title,
  dirs,
  includeAcp = true,
  apply = false,
  homes = defaultHomes(),
} = {}) {
  const uniqueDirs = []
  const seen = new Set()
  for (const raw of dirs || []) {
    const resolved = displayPath(path.resolve(raw))
    const key = normPath(resolved)
    if (!key || seen.has(key)) continue
    seen.add(key)
    uniqueDirs.push(resolved)
  }

  if (uniqueDirs.length === 0) {
    throw new Error('Provide at least one directory to unify.')
  }

  const missing = uniqueDirs.filter((d) => !safeStat(d)?.isDirectory())
  if (missing.length > 0) {
    throw new Error(`Directory not found: ${missing.join(', ')}`)
  }

  const primaryDir = uniqueDirs[0]
  const trackedDirs = uniqueDirs.slice(1)
  const resolvedTitle = title || path.basename(primaryDir)

  const existingProjects = loadT3Projects(homes)
  const existing = existingProjects.find((p) => normPath(p.workspaceRoot) === normPath(primaryDir))
  const threads = collectProjectThreads(uniqueDirs, homes)

  const byAgent = { codex: 0, claude: 0, antigravity: 0, t3: 0 }
  for (const t of threads) {
    byAgent[t.source] = (byAgent[t.source] || 0) + 1
  }

  const plan = {
    mode: apply ? 'apply' : 'dry-run',
    title: resolvedTitle,
    primaryDir,
    trackedDirs,
    existingT3Project: existing ? { projectId: existing.projectId, title: existing.title } : null,
    discoveredThreads: {
      total: threads.length,
      ...byAgent,
    },
    includeAcp,
    actions: [],
  }

  const addArgs = ['project', 'add', '--title', resolvedTitle]
  for (const extra of trackedDirs) addArgs.push('--track', extra)
  addArgs.push(primaryDir)
  plan.actions.push({ type: 't3-project-add', args: addArgs })

  if (!apply) {
    return { plan, applied: null }
  }

  runT3Cli(addArgs, { t3Home: homes.t3 })

  const refreshedProjects = loadT3Projects(homes)
  const target = refreshedProjects.find((p) => normPath(p.workspaceRoot) === normPath(primaryDir))
  if (!target) {
    throw new Error(`T3 project was added, but could not be found in statev2.sqlite for ${primaryDir}.`)
  }

  const client = new T3BridgeClient(homes.t3)
  let importSummary = null
  try {
    await client.open({ write: true, label: 't3-wiskisync-unify' })
    importSummary = await client.importAllForProject(target.projectId, target.workspaceRoot, {
      trackedFolders: trackedDirs,
      includeAcp,
    })
  } finally {
    client.close()
  }

  return {
    plan,
    applied: {
      projectId: target.projectId,
      title: target.title,
      workspaceRoot: target.workspaceRoot,
      trackedFolders: trackedDirs,
      importSummary,
    },
  }
}
