import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultHomes, safeStat } from './utils.mjs'

const TASK_NAME = 'T3WiskiSyncAuto'
const LAUNCHD_LABEL = 'dev.elwiski.t3-wiskisync'

function cliEntryPath() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..', 'bin', 't3-wiskisync.mjs')
}

export function daemonStatus({ homes = defaultHomes() } = {}) {
  const logFile = path.join(homes.wiskisync, 'last-sync.log')
  const logs = safeStat(logFile)?.isFile()
    ? fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-12)
    : []

  let scheduler = { platform: process.platform, installed: false, state: 'unknown' }

  if (process.platform === 'win32') {
    const ps = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$t = Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue; if ($t) { $i = Get-ScheduledTaskInfo -TaskName '${TASK_NAME}'; [pscustomobject]@{ installed=$true; state=$t.State.ToString(); lastRun=$i.LastRunTime.ToString('s'); nextRun=$i.NextRunTime.ToString('s'); lastResult=$i.LastTaskResult } | ConvertTo-Json -Compress } else { '{"installed":false,"state":"not-installed"}' }`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    if (ps.status === 0 && ps.stdout.trim()) {
      try {
        scheduler = { platform: 'win32', ...JSON.parse(ps.stdout.trim()) }
      } catch {}
    }
  } else if (process.platform === 'darwin') {
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
    scheduler = {
      platform: 'darwin',
      installed: safeStat(plist)?.isFile() === true,
      plist,
      state: safeStat(plist)?.isFile() ? 'installed' : 'not-installed',
    }
  } else {
    const cron = spawnSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const hasCron = cron.status === 0 && cron.stdout.includes('t3-wiskisync')
    scheduler = {
      platform: process.platform,
      installed: hasCron,
      state: hasCron ? 'installed' : 'not-installed',
    }
  }

  return { scheduler, logFile, recentLogs: logs }
}

export function enableDaemon({ intervalMinutes = 10, homes = defaultHomes() } = {}) {
  fs.mkdirSync(homes.wiskisync, { recursive: true })
  const entry = cliEntryPath()
  const nodeExe = process.execPath

  if (process.platform === 'win32') {
    const vbsPath = path.join(homes.wiskisync, 'run-hidden.vbs')
    const cmd = `"${nodeExe}" "${entry}" sync --from-t3 --import-t3 --apply`
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      `sh.Run ${JSON.stringify(cmd)}, 0, False`,
    ].join('\r\n')
    fs.writeFileSync(vbsPath, `${vbs}\r\n`, 'utf8')

    const psCmd = [
      `$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '"${vbsPath}"'`,
      `$trigger1 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes ${intervalMinutes})`,
      `$trigger2 = New-ScheduledTaskTrigger -AtLogOn`,
      `$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5)`,
      `Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger @($trigger1,$trigger2) -Settings $settings -Force | Out-Null`,
      `Enable-ScheduledTask -TaskName '${TASK_NAME}' | Out-Null`,
    ].join('; ')
    const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (res.status !== 0) {
      throw new Error(`Failed to register Windows scheduled task: ${(res.stderr || res.stdout).trim()}`)
    }
    return { platform: 'win32', taskName: TASK_NAME, intervalMinutes, wrapper: vbsPath, state: 'enabled' }
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
    fs.mkdirSync(path.dirname(plistPath), { recursive: true })
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${nodeExe}</string>
    <string>${entry}</string>
    <string>sync</string>
    <string>--from-t3</string>
    <string>--import-t3</string>
    <string>--apply</string>
  </array>
  <key>StartInterval</key><integer>${intervalMinutes * 60}</integer>
  <key>RunAtLoad</key><true/>
</dict></plist>
`
    fs.writeFileSync(plistPath, plist, 'utf8')
    spawnSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
    spawnSync('launchctl', ['load', plistPath], { stdio: 'ignore' })
    return { platform: 'darwin', label: LAUNCHD_LABEL, plistPath, intervalMinutes, state: 'enabled' }
  }

  return {
    platform: process.platform,
    state: 'manual-cron-hint',
    cronLine: `*/${intervalMinutes} * * * * "${nodeExe}" "${entry}" sync --from-t3 --import-t3 --apply`,
  }
}

export function disableDaemon() {
  if (process.platform === 'win32') {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `if (Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue) { Disable-ScheduledTask -TaskName '${TASK_NAME}' | Out-Null; 'disabled' } else { 'not-installed' }`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    return { platform: 'win32', taskName: TASK_NAME, state: (res.stdout || '').trim() || 'disabled' }
  }

  if (process.platform === 'darwin') {
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
    if (safeStat(plistPath)?.isFile()) {
      spawnSync('launchctl', ['unload', plistPath], { stdio: 'ignore' })
      fs.unlinkSync(plistPath)
      return { platform: 'darwin', label: LAUNCHD_LABEL, state: 'disabled' }
    }
    return { platform: 'darwin', label: LAUNCHD_LABEL, state: 'not-installed' }
  }

  return { platform: process.platform, state: 'manual-cron-remove' }
}
