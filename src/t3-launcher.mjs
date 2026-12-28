import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { safeStat } from './utils.mjs'

function defaultIsFile(targetPath) {
  return safeStat(targetPath)?.isFile() === true
}

function isSafeScriptPath(script, isFile) {
  if (!path.win32.isAbsolute(script) || !/\.(?:mjs|cjs|js)$/i.test(script)) return false
  if (script.split(/[\\/]/).includes('..')) return false
  if (isFile(script)) return true
  const asar = /^(.+\.asar)[\\/].+$/i.exec(script)?.[1]
  return Boolean(asar && isFile(asar))
}

/**
 * Parse a Windows t3.cmd launcher safely without invoking cmd.exe.
 * Supports both standalone 2-line shims and T3 Code Desktop Electron-as-Node launchers.
 */
export function parseWindowsShim(content, shimPath, isFile = defaultIsFile) {
  const simple = /^@echo off\r?\n"([^"]+)" %\*\s*$/.exec(content)?.[1]
  if (simple) {
    if (path.win32.isAbsolute(simple) && /\.exe$/i.test(simple) && isFile(simple)) {
      return { command: simple, args: [] }
    }
    return undefined
  }

  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  if (lines[0]?.toLowerCase() !== '@echo off') return undefined
  const electronAsNode = lines.some((line) => /^set\s+"ELECTRON_RUN_AS_NODE=1"$/i.test(line))
  if (!electronAsNode) return undefined

  const launchPattern = /^"([^"]+)"\s+"([^"]+)"\s+%\*$/
  const launchLines = lines.filter((line) => launchPattern.test(line))
  if (launchLines.length !== 1) return undefined

  const match = launchPattern.exec(launchLines[0] ?? '')
  if (!match) return undefined
  const [, executable, script] = match
  if (!executable || !script) return undefined
  if (!path.win32.isAbsolute(executable) || !/\.exe$/i.test(executable) || !isFile(executable)) {
    return undefined
  }
  if (!isSafeScriptPath(script, isFile)) return undefined

  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    T3CODE_CLI_PATH: shimPath,
  }
  if (lines.some((line) => /^set\s+"T3CODE_DESKTOP_CLI_LAUNCHER=1"$/i.test(line))) {
    env.T3CODE_DESKTOP_CLI_LAUNCHER = '1'
  }
  return { command: executable, args: [script], env }
}

/**
 * Resolve the T3 CLI command specification across Windows, macOS, and Linux
 * without passing arguments through a shell.
 */
export function resolveT3Command(options = {}) {
  const platform = options.platform || process.platform
  const t3Home = options.t3Home || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3')

  if (platform !== 'win32') {
    const localBin = path.join(t3Home, 'bin', 't3')
    if (safeStat(localBin)?.isFile()) return { command: localBin, args: [] }
    return { command: 't3', args: [] }
  }

  const pathEnv = options.pathEnv ?? process.env.PATH ?? ''
  const candidates = [
    ...pathEnv.split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')),
    path.join(t3Home, 'bin'),
  ].filter(Boolean)

  const seen = new Set()
  for (const root of candidates) {
    const key = root.toLowerCase()
    if (seen.has(key) || !path.isAbsolute(root)) continue
    seen.add(key)

    const shim = path.join(root, 't3.cmd')
    const info = safeStat(shim)
    if (info?.isFile() && info.size <= 4096) {
      const parsed = parseWindowsShim(fs.readFileSync(shim, 'utf8'), shim)
      if (parsed) return parsed
    }

    const exe = path.join(root, 't3.exe')
    if (safeStat(exe)?.isFile()) {
      return { command: exe, args: [] }
    }
  }
  return undefined
}

export function runT3Cli(args, options = {}) {
  const t3Home = options.t3Home || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3')
  const spec = options.spec || resolveT3Command({ t3Home })
  if (!spec) {
    throw new Error('T3 CLI not found on PATH or in ~/.t3/bin. Install T3 Code first.')
  }
  const result = spawnSync(spec.command, [...spec.args, ...args], {
    encoding: 'utf8',
    input: options.input,
    stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...spec.env, T3CODE_HOME: t3Home },
    timeout: options.timeout ?? 30_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(`t3 ${args.slice(0, 3).join(' ')} failed (exit ${result.status}): ${detail}`)
  }
  return (result.stdout || '').trim()
}

export function getT3Version(options = {}) {
  try {
    return runT3Cli(['--version'], options)
  } catch {
    return null
  }
}

export function getT3RuntimeOrigin(t3Home) {
  const runtimePath = path.join(
    t3Home || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3'),
    'userdata',
    'server-runtime.json',
  )
  if (!safeStat(runtimePath)?.isFile()) return null
  try {
    const data = JSON.parse(fs.readFileSync(runtimePath, 'utf8'))
    const origin =
      data.origin || (data.host && data.port ? `http://${data.host}:${data.port}` : null)
    if (!origin) return null
    const parsed = new URL(origin)
    const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
    if (!allowedHosts.has(parsed.hostname)) return null
    return `${parsed.protocol}//${parsed.host}`
  } catch {
    return null
  }
}
