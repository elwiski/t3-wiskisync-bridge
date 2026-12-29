import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildMergedHandoff, selectThreads } from './merge.mjs'
import { collectProjectThreads } from './providers.mjs'
import { getT3Version, runT3Cli } from './t3-launcher.mjs'
import { defaultHomes, displayPath, ensureGitExcluded, safeStat } from './utils.mjs'

const PROFILES_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'profiles',
  'workflows.json',
)

export function loadWorkflowProfiles(customPath) {
  const file = customPath || PROFILES_PATH
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function normalizeProviderKey(raw, catalog) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
  if (!s) return null
  for (const [key, def] of Object.entries(catalog.providers || {})) {
    if (key.toLowerCase() === s) return key
    if ((def.aliases || []).some((a) => a.toLowerCase() === s)) return key
  }
  return null
}

export function detectActiveT3Providers(homes = defaultHomes(), catalog = loadWorkflowProfiles()) {
  const settingsPath = path.join(homes.t3, 'userdata', 'settings.json')
  const detected = []
  const seen = new Set()

  if (safeStat(settingsPath)?.isFile()) {
    try {
      const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
      const instances = data?.providerInstances
      if (instances && typeof instances === 'object') {
        for (const [id, cfg] of Object.entries(instances)) {
          if (!cfg || typeof cfg !== 'object' || cfg.enabled === false) continue
          const canonical = normalizeProviderKey(id, catalog)
          if (canonical && !seen.has(canonical)) {
            seen.add(canonical)
            detected.push({
              provider: canonical,
              source: 't3-settings',
              plan: catalog.providers[canonical].defaultPlan,
            })
          }
        }
      }
    } catch {}
  }

  // Fallback: detect local provider config directories when T3 settings are absent
  if (detected.length === 0) {
    const checks = [
      ['claudeAgent', safeStat(homes.claude)?.isDirectory() || safeStat(homes.claudeJson)?.isFile()],
      ['codex', safeStat(homes.codex)?.isDirectory()],
      ['antigravity', safeStat(path.join(homes.gemini, 'antigravity'))?.isDirectory()],
    ]
    for (const [key, exists] of checks) {
      if (exists && catalog.providers[key] && !seen.has(key)) {
        seen.add(key)
        detected.push({
          provider: key,
          source: 'local-home',
          plan: catalog.providers[key].defaultPlan,
        })
      }
    }
  }

  return detected
}

export function parsePlanOverrides(rawPlans, catalog) {
  const out = {}
  if (!rawPlans) return out
  for (const part of String(rawPlans).split(',')) {
    const [rawProv, rawPlan] = part.split(':').map((s) => s.trim())
    if (!rawProv || !rawPlan) continue
    const key = normalizeProviderKey(rawProv, catalog)
    if (key) out[key] = rawPlan.toLowerCase()
  }
  return out
}

export function suggestWorkflow({
  goal = 'feature',
  projectDir,
  providersOverride = null,
  plansOverride = null,
  balanceQuota = true,
  save = false,
  homes = defaultHomes(),
  catalog = loadWorkflowProfiles(),
} = {}) {
  const workflow = catalog.workflows[goal]
  if (!workflow) {
    const valid = Object.keys(catalog.workflows).join(', ')
    throw new Error(`Unknown workflow goal "${goal}". Available goals: ${valid}`)
  }

  const planMap = parsePlanOverrides(plansOverride, catalog)
  let active = []

  if (providersOverride) {
    const parts = Array.isArray(providersOverride)
      ? providersOverride
      : String(providersOverride).split(',')
    const seen = new Set()
    for (const raw of parts) {
      const key = normalizeProviderKey(raw, catalog)
      if (key && !seen.has(key)) {
        seen.add(key)
        active.push({
          provider: key,
          source: 'override',
          plan: planMap[key] || catalog.providers[key].defaultPlan,
        })
      }
    }
  } else {
    active = detectActiveT3Providers(homes, catalog).map((item) => ({
      ...item,
      plan: planMap[item.provider] || item.plan,
    }))
  }

  if (active.length === 0) {
    // Graceful default when no local config exists yet
    active = [
      { provider: 'claudeAgent', source: 'default', plan: 'pro' },
      { provider: 'codex', source: 'default', plan: 'plus' },
      { provider: 'antigravity', source: 'default', plan: 'google-ai' },
    ]
  }

  const usageCount = Object.fromEntries(active.map((a) => [a.provider, 0]))
  const assignments = []

  for (let i = 0; i < workflow.steps.length; i++) {
    const step = workflow.steps[i]
    const scored = active.map((entry) => {
      const def = catalog.providers[entry.provider]
      const baseScore = Number(def.scores?.[step.role] ?? 7.5)
      const planCfg = def.plans?.[entry.plan] || { quotaWeight: 1.0, label: entry.plan }
      // Spread workload across active flat-rate subscriptions when balanceQuota is enabled
      const quotaPenalty = balanceQuota && active.length > 1 ? usageCount[entry.provider] * 1.15 : 0
      const planBonus = (planCfg.quotaWeight - 1.0) * 1.5
      const effectiveScore = Number((baseScore + planBonus - quotaPenalty).toFixed(2))
      return {
        provider: entry.provider,
        displayName: def.displayName,
        plan: entry.plan,
        planLabel: planCfg.label,
        baseScore,
        effectiveScore,
      }
    })

    scored.sort((a, b) => b.effectiveScore - a.effectiveScore)
    const winner = scored[0]
    usageCount[winner.provider] += 1

    const reason =
      active.length === 1
        ? `Only active provider (${winner.displayName})`
        : usageCount[winner.provider] === 1
          ? `Top ${step.role} fit (${winner.baseScore}/10) with fresh subscription quota (${winner.planLabel})`
          : `Best ${step.role} score (${winner.baseScore}/10) across your active plans`

    assignments.push({
      stepNumber: i + 1,
      id: step.id,
      title: step.title,
      role: step.role,
      provider: winner.provider,
      displayName: winner.displayName,
      plan: winner.planLabel,
      score: winner.baseScore,
      effectiveScore: winner.effectiveScore,
      reason,
      prompt: step.prompt,
      alternatives: scored.slice(1, 3).map((s) => `${s.displayName} (${s.baseScore}/10)`),
    })
  }

  const resolvedProject = projectDir ? displayPath(path.resolve(projectDir)) : null
  const markdown = renderWorkflowMarkdown({
    goal,
    workflow,
    active,
    assignments,
    projectDir: resolvedProject,
    updatedAt: catalog.updatedAt,
  })

  let savedFile = null
  if (save) {
    const targetDir = resolvedProject || displayPath(process.cwd())
    const outDir = path.join(targetDir, '.t3-wiskisync')
    fs.mkdirSync(outDir, { recursive: true })
    savedFile = path.join(outDir, `workflow-${goal}.md`)
    fs.writeFileSync(savedFile, markdown, 'utf8')
    ensureGitExcluded(targetDir, ['.t3-wiskisync/', 'AGENT_CONTEXT.md'])
  }

  return {
    goal,
    title: workflow.title,
    description: workflow.description,
    profileVersion: catalog.updatedAt,
    balanceQuota,
    activeProviders: active.map((a) => ({
      provider: a.provider,
      displayName: catalog.providers[a.provider].displayName,
      plan: a.plan,
      source: a.source,
    })),
    quotaSpread: usageCount,
    steps: assignments,
    savedFile,
    markdown,
  }
}

export function renderWorkflowMarkdown({ goal, workflow, active, assignments, projectDir, updatedAt }) {
  const lines = [
    `# Recommended Multi-Agent Workflow: ${workflow.title} (\`${goal}\`)`,
    '',
    `> Generated by \`t3-wiskisync-bridge\` (profile baseline: ${updatedAt}).`,
    '',
    workflow.description,
    '',
  ]
  if (projectDir) lines.push(`- **Project:** \`${projectDir}\``)
  lines.push(
    `- **Active providers:** ${active.map((a) => `${a.provider} (${a.plan})`).join(', ')}`,
    '',
    '## Step-by-Step Assignment',
    '',
    '| Step | Phase | Assigned Agent | Role | Why |',
    '| --- | --- | --- | --- | --- |',
  )

  for (const s of assignments) {
    lines.push(`| ${s.stepNumber} | ${s.title} | **${s.displayName}** | \`${s.role}\` | ${s.reason} |`)
  }

  lines.push('', '## Execution & Handoff Playbook', '')
  for (const s of assignments) {
    lines.push(`### Step ${s.stepNumber} — ${s.title} (${s.displayName})`)
    lines.push(`- **Prompt starter:** ${s.prompt}`)
    if (s.alternatives.length > 0) {
      lines.push(`- **Backup agents:** ${s.alternatives.join(', ')}`)
    }
    lines.push('')
  }

  lines.push(
    '## Cross-Agent Handoff Commands',
    '',
    '```bash',
    '# Refresh shared AGENT_CONTEXT.md between steps',
    't3-wiskisync sync --from-t3 --import-t3',
    '',
    '# Merge threads from multiple agents into one new T3 Code thread',
    't3-wiskisync threads --project .',
    't3-wiskisync merge --project . --threads all --into-t3 --apply',
    '```',
    '',
  )

  return lines.join('\n')
}

function probeBinaryVersion(bin, args = ['--version']) {
  if (!bin) return null
  try {
    const res = spawnSync(bin, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    })
    if (res.status !== 0) return null
    return (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

export function detectInstalledVersions(homes = defaultHomes()) {
  const settingsPath = path.join(homes.t3, 'userdata', 'settings.json')
  let settings = {}
  if (safeStat(settingsPath)?.isFile()) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    } catch {}
  }

  const instances = settings?.providerInstances || {}
  const customBin = (id) =>
    instances?.[id]?.config?.binaryPath ||
    instances?.[id]?.binaryPath ||
    instances?.[id]?.executablePath ||
    null

  return {
    t3: getT3Version({ t3Home: homes.t3 }),
    claudeAgent: probeBinaryVersion(customBin('claudeAgent') || 'claude'),
    codex: probeBinaryVersion(customBin('codex') || 'codex'),
    antigravity: probeBinaryVersion(customBin('antigravity') || 'agy'),
    opencode: probeBinaryVersion(customBin('opencode') || 'opencode'),
  }
}

export function launchWorkflow({
  goal = 'feature',
  projectDir,
  taskTitle = null,
  threadsSelector = null,
  providersOverride = null,
  plansOverride = null,
  balanceQuota = true,
  apply = false,
  homes = defaultHomes(),
  catalog = loadWorkflowProfiles(),
} = {}) {
  const dir = displayPath(path.resolve(projectDir || process.cwd()))
  const plan = suggestWorkflow({
    goal,
    projectDir: dir,
    providersOverride,
    plansOverride,
    balanceQuota,
    save: false,
    homes,
    catalog,
  })

  const step1 = plan.steps[0]
  let mergedSection = ''
  let mergedCount = 0
  if (threadsSelector) {
    const allThreads = collectProjectThreads([dir], homes)
    const chosen = selectThreads(allThreads, threadsSelector)
    mergedCount = chosen.length
    if (chosen.length > 0) {
      mergedSection = `\n---\n\n${buildMergedHandoff({
        projectTitle: path.basename(dir),
        projectDir: dir,
        selectedThreads: chosen,
      })}`
    }
  }

  const headerTitle = taskTitle
    ? `[Workflow:${goal}] ${taskTitle} — Step 1 (${step1.displayName})`
    : `[Workflow:${goal}] Step 1: ${step1.title} (${step1.displayName})`

  const bundle = [
    `# ${headerTitle}`,
    '',
    taskTitle ? `- **Task / Objective:** ${taskTitle}` : '',
    `- **Assigned Agent (Step 1 of ${plan.steps.length}):** ${step1.displayName} (${step1.plan})`,
    `- **Step Goal:** ${step1.title}`,
    `- **Instructions:** ${step1.prompt}`,
    '',
    '## Full Pipeline Overview',
    ...plan.steps.map(
      (s) => `${s.stepNumber}. **${s.displayName}** — ${s.title} (\`${s.role}\`)`,
    ),
    mergedSection,
  ]
    .filter((l) => l !== null && l !== undefined)
    .join('\n')

  const outDir = path.join(dir, '.t3-wiskisync')
  const outFile = path.join(outDir, `launch-${goal}.md`)
  let t3ThreadId = null

  if (apply) {
    fs.mkdirSync(outDir, { recursive: true })
    fs.writeFileSync(outFile, `${bundle.trimEnd()}\n`, 'utf8')
    ensureGitExcluded(dir, ['.t3-wiskisync/', 'AGENT_CONTEXT.md'])
    t3ThreadId = runT3Cli(['thread', 'start', '--title', headerTitle, dir, '-'], {
      t3Home: homes.t3,
      input: bundle,
    }).trim()
  }

  return {
    mode: apply ? 'apply' : 'dry-run',
    goal,
    projectDir: dir,
    threadTitle: headerTitle,
    step1,
    mergedThreadsCount: mergedCount,
    outputFile: outFile,
    t3ThreadId,
    steps: plan.steps,
  }
}

export function listWorkflowCatalog(homes = defaultHomes(), catalog = loadWorkflowProfiles()) {
  const versions = detectInstalledVersions(homes)
  return {
    schemaVersion: catalog.schemaVersion,
    updatedAt: catalog.updatedAt,
    installedVersions: versions,
    detectedProviders: detectActiveT3Providers(homes, catalog).map((d) => ({
      provider: d.provider,
      displayName: catalog.providers[d.provider].displayName,
      plan: d.plan,
      version: versions[d.provider] || null,
      source: d.source,
    })),
    goals: Object.entries(catalog.workflows).map(([id, w]) => ({
      id,
      title: w.title,
      description: w.description,
      stepCount: w.steps.length,
    })),
  }
}
