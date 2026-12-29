import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadOrcaProjects, resolveOrcaDataDir } from './orca.mjs'
import { getT3RuntimeOrigin, getT3Version, resolveT3Command, runT3Cli } from './t3-launcher.mjs'
import { defaultHomes, safeStat } from './utils.mjs'

function commandExists(cmd) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which'
  try {
    const out = execFileSync(probe, [cmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim()
    return out.split(/\r?\n/)[0] || null
  } catch {
    return null
  }
}

export function normalizeTargetName(raw) {
  const s = String(raw || 'portable').trim().toLowerCase()
  if (s === 'agy' || s === 'antigravity' || s === 'gemini') return 'antigravity'
  if (s === 't3' || s === 't3-code' || s === 't3code') return 't3'
  if (s === 'claude' || s === 'claude-code' || s === 'claudecode') return 'claude'
  if (s === 'codex' || s === 'openai-codex') return 'codex'
  if (s === 'opencode' || s === 'open-code') return 'opencode'
  if (s === 'orca' || s === 'orca-ade') return 'orca'
  if (s === 'conductor') return 'conductor'
  if (s === 'superset' || s === 'paradev') return 'superset'
  if (s === 'cursor') return 'cursor'
  if (s === 'auto') return 'auto'
  return 'portable'
}

export function detectWorkbenches({ homes = defaultHomes(), env = process.env, probeCli = commandExists } = {}) {
  const home = homes.home || os.homedir()
  const t3Spec = resolveT3Command({ t3Home: homes.t3 })
  const t3Origin = getT3RuntimeOrigin(homes.t3)
  const t3Version = t3Spec ? getT3Version({ t3Home: homes.t3 }) : null

  const agyAddr = env.ANTIGRAVITY_LS_ADDRESS || null
  const agyCsrf = env.ANTIGRAVITY_CSRF_TOKEN || null
  const agyDir = path.join(homes.gemini, 'antigravity')
  const agyInstalled = Boolean(safeStat(agyDir)?.isDirectory() || agyAddr)

  const claudeCli = probeCli('claude')
  const claudeInstalled = Boolean(claudeCli || safeStat(homes.claude)?.isDirectory())

  const codexCli = probeCli('codex')
  const codexInstalled = Boolean(codexCli || safeStat(homes.codex)?.isDirectory())

  const openCodeCli = probeCli('opencode')
  const openCodeInstalled = Boolean(
    openCodeCli || safeStat(path.join(home, '.config', 'opencode'))?.isDirectory(),
  )

  const orcaCli = probeCli('orca')
  const orcaDataDir = resolveOrcaDataDir({ homes, env })
  const orcaProjects = orcaDataDir ? loadOrcaProjects({ homes, env }) : []
  const orcaInstalled = Boolean(orcaCli || orcaDataDir)

  const cursorInstalled = Boolean(
    probeCli('cursor') || safeStat(path.join(home, '.cursor'))?.isDirectory(),
  )

  const conductorInstalled = Boolean(
    safeStat(path.join(home, '.conductor'))?.isDirectory() ||
      safeStat(path.join(home, 'Library', 'Application Support', 'Conductor'))?.isDirectory(),
  )

  const supersetInstalled = Boolean(
    safeStat(path.join(home, '.superset'))?.isDirectory() ||
      safeStat(path.join(home, '.paradev'))?.isDirectory(),
  )

  return [
    {
      id: 't3',
      name: 'T3 Code',
      kind: 'ade',
      installed: Boolean(t3Spec || safeStat(homes.t3)?.isDirectory()),
      running: Boolean(t3Origin),
      version: t3Version,
      endpoint: t3Origin,
      canRead: true,
      writeMode: 'native-cli',
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      kind: 'agent-ade',
      installed: agyInstalled,
      running: Boolean(agyAddr && agyCsrf),
      endpoint: agyAddr ? `http://${agyAddr}` : null,
      canRead: true,
      writeMode: agyAddr && agyCsrf ? 'native-api' : 'portable-bridge',
    },
    {
      id: 'claude',
      name: 'Claude Code',
      kind: 'agent-cli',
      installed: claudeInstalled,
      running: false,
      binary: claudeCli,
      canRead: true,
      writeMode: claudeCli ? 'native-cli' : 'portable-bridge',
    },
    {
      id: 'codex',
      name: 'Codex',
      kind: 'agent-cli',
      installed: codexInstalled,
      running: false,
      binary: codexCli,
      canRead: true,
      writeMode: codexCli ? 'native-cli' : 'portable-bridge',
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      kind: 'agent-cli',
      installed: openCodeInstalled,
      running: false,
      binary: openCodeCli,
      canRead: true,
      writeMode: openCodeCli ? 'native-cli' : 'portable-bridge',
    },
    {
      id: 'orca',
      name: 'Orca',
      kind: 'ade',
      installed: orcaInstalled,
      running: false,
      binary: orcaCli,
      dataDir: orcaDataDir,
      projectsCount: orcaProjects.length,
      canRead: Boolean(orcaDataDir),
      writeMode: 'portable-bridge',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      kind: 'ade',
      installed: cursorInstalled,
      running: false,
      canRead: false,
      writeMode: 'portable-bridge',
    },
    {
      id: 'conductor',
      name: 'Conductor',
      kind: 'ade',
      installed: conductorInstalled,
      running: false,
      canRead: false,
      writeMode: 'portable-bridge',
    },
    {
      id: 'superset',
      name: 'Superset (Paradev)',
      kind: 'ade',
      installed: supersetInstalled,
      running: false,
      canRead: false,
      writeMode: 'portable-bridge',
    },
    {
      id: 'portable',
      name: 'Portable (.wiskisync + AGENT_CONTEXT.md)',
      kind: 'universal',
      installed: true,
      running: true,
      canRead: true,
      writeMode: 'universal-files',
    },
  ]
}

export function pickAutoTarget(workbenches) {
  const byId = new Map(workbenches.map((w) => [w.id, w]))
  if (byId.get('antigravity')?.running) return 'antigravity'
  if (byId.get('t3')?.running) return 't3'
  if (byId.get('orca')?.installed) return 'orca'
  if (byId.get('t3')?.installed) return 't3'
  if (byId.get('claude')?.installed) return 'claude'
  if (byId.get('codex')?.installed) return 'codex'
  return 'portable'
}

export async function createAntigravityConversation({
  title,
  promptText,
  tags = ['wiskisync', 'handoff'],
  model,
  projectId,
  env = process.env,
  fetchFn = globalThis.fetch,
}) {
  const addr = env.ANTIGRAVITY_LS_ADDRESS
  const csrf = env.ANTIGRAVITY_CSRF_TOKEN
  if (!addr || !csrf) {
    return {
      delivered: false,
      method: 'portable-fallback',
      reason:
        'ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN not present in this shell. Open Antigravity and reference the saved handoff file.',
    }
  }
  const url = `http://${addr}/product.v1.ConversationService/CreateConversation`
  const body = {
    title,
    tags,
    prompt: [{ text: promptText }],
  }
  if (model) body.model = model
  if (projectId || env.ANTIGRAVITY_PROJECT_ID) {
    body.projectId = projectId || env.ANTIGRAVITY_PROJECT_ID
  }
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
      'x-antigravity-csrf-token': csrf,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`Antigravity ConversationService returned HTTP ${res.status}: ${errText.slice(0, 200)}`)
  }
  const json = await res.json()
  const convId = json?.conversation?.conversationId || json?.conversation?.id || null
  return {
    delivered: true,
    method: 'antigravity-conversation-api',
    conversationId: convId,
    endpoint: url,
  }
}

export async function deliverHandoff({
  target = 'portable',
  projectDir,
  title,
  brief,
  briefFile,
  archiveFile,
  provider,
  model,
  projectId,
  apply = false,
  launch = false,
  homes = defaultHomes(),
  env = process.env,
  fetchFn = globalThis.fetch,
  runT3Fn = runT3Cli,
  spawnFn = spawnSync,
} = {}) {
  const resolved = normalizeTargetName(target)
  const relBrief = path.relative(projectDir, briefFile).replace(/\\/g, '/')
  const relArchive = path.relative(projectDir, archiveFile).replace(/\\/g, '/')

  if (resolved === 'portable') {
    return {
      target: 'portable',
      delivered: apply,
      method: 'universal-files',
      nextStep: `Any agent or ADE can read ${relBrief} (full archive: ${relArchive}).`,
    }
  }

  if (resolved === 't3') {
    const args = ['thread', 'start', '--title', title]
    if (provider && model) args.push('--provider', provider, '--model', model)
    args.push(projectDir, '-')
    if (!apply) {
      return {
        target: 't3',
        delivered: false,
        method: 't3-cli',
        command: `t3 ${args.join(' ')}`,
      }
    }
    const threadId = runT3Fn(args, { t3Home: homes.t3, input: brief }).trim()
    return {
      target: 't3',
      delivered: true,
      method: 't3-cli',
      threadId,
    }
  }

  if (resolved === 'antigravity') {
    if (!apply) {
      return {
        target: 'antigravity',
        delivered: false,
        method: env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN ? 'antigravity-conversation-api' : 'portable-fallback',
        endpoint: env.ANTIGRAVITY_LS_ADDRESS
          ? `http://${env.ANTIGRAVITY_LS_ADDRESS}/product.v1.ConversationService/CreateConversation`
          : null,
        nextStep: `Will create a titled Antigravity conversation with Layer-1 brief (${relBrief}) pointing to Layer-2 archive (${relArchive}).`,
      }
    }
    const res = await createAntigravityConversation({
      title,
      promptText: brief,
      model,
      projectId,
      env,
      fetchFn,
    })
    return {
      target: 'antigravity',
      ...res,
      nextStep: res.delivered
        ? `Opened in Antigravity (conversationId=${res.conversationId || 'created'}).`
        : `Saved portable handoff at ${relBrief}; open Antigravity in ${projectDir} and ask it to read ${relBrief}.`,
    }
  }

  if (resolved === 'claude' || resolved === 'codex' || resolved === 'opencode') {
    const starterPrompt = `Read ${relBrief} (and ${relArchive} only if you need older details) and continue the task.`
    const cliCmd =
      resolved === 'claude'
        ? ['claude', starterPrompt]
        : resolved === 'codex'
          ? ['codex', starterPrompt]
          : ['opencode', '--prompt', starterPrompt]
    if (!apply || !launch) {
      return {
        target: resolved,
        delivered: apply,
        launched: false,
        method: 'agent-cli-handoff',
        command: `${cliCmd[0]} "${starterPrompt}"`,
        nextStep: `Run in ${projectDir}: ${cliCmd[0]} "${starterPrompt}" (or pass --apply --launch).`,
      }
    }
    const run = spawnFn(cliCmd[0], cliCmd.slice(1), {
      cwd: projectDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    return {
      target: resolved,
      delivered: true,
      launched: run.status === 0,
      exitCode: run.status,
      method: 'agent-cli-launch',
      command: `${cliCmd[0]} "${starterPrompt}"`,
    }
  }

  // Orca, Cursor, Conductor, Superset -> portable neutral bundle + workspace guidance
  return {
    target: resolved,
    delivered: apply,
    method: 'portable-bridge',
    nextStep: `Open ${projectDir} in ${resolved} — AGENT_CONTEXT.md and ${relBrief} are ready (full archive: ${relArchive}).`,
  }
}
