import os from 'node:os'
import path from 'node:path'
import { getT3RuntimeOrigin, runT3Cli } from './t3-launcher.mjs'
import { normPath } from './utils.mjs'

/**
 * Official T3 Code WebSocket RPC client (orchestrationProtocol=2).
 * Issues a short-lived local auth session via the T3 CLI, runs RPC calls,
 * and always revokes the session on close().
 */
export class T3BridgeClient {
  constructor(t3Home) {
    this.t3Home = t3Home || process.env.T3CODE_HOME || path.join(os.homedir(), '.t3')
    this.sessionId = null
    this.ws = null
    this.seq = 0
    this.pending = new Map()
  }

  async open({ write = false, label = 't3-wiskisync-bridge', ttl = '15m' } = {}) {
    const origin = getT3RuntimeOrigin(this.t3Home)
    if (!origin) {
      throw new Error('T3 Code backend is not running (no loopback server-runtime.json found).')
    }

    try {
      await fetch(`${origin}/`, { signal: AbortSignal.timeout(3000) })
    } catch {
      throw new Error(`T3 Code backend at ${origin} is unreachable. Open T3 Code and retry.`)
    }

    const scopes = ['--scope', 'orchestration:read']
    if (write) scopes.push('--scope', 'orchestration:operate')

    try {
      const issued = JSON.parse(
        runT3Cli(
          ['auth', 'session', 'issue', ...scopes, '--ttl', ttl, '--label', label, '--json'],
          { t3Home: this.t3Home },
        ),
      )
      if (!issued?.sessionId || !issued?.token) {
        throw new Error('Unexpected response from t3 auth session issue.')
      }
      this.sessionId = issued.sessionId

      const ticketRes = await fetch(`${origin}/api/auth/websocket-ticket`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${issued.token}` },
      })
      if (!ticketRes.ok) {
        throw new Error(`T3 WebSocket ticket request failed (HTTP ${ticketRes.status}).`)
      }
      const ticketData = await ticketRes.json()
      const ticket = ticketData.ticket ?? ticketData.token ?? ticketData.wsTicket
      if (typeof ticket !== 'string' || !ticket) {
        throw new Error('Unsupported T3 WebSocket ticket payload.')
      }

      const wsUrl = new URL(`${origin.replace(/^http/, 'ws')}/ws`)
      wsUrl.searchParams.set('orchestrationProtocol', '2')
      wsUrl.searchParams.set('wsTicket', ticket)

      const ws = new WebSocket(wsUrl)
      this.ws = ws

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('T3 WebSocket connection timed out.')), 10_000)
        ws.onopen = () => {
          clearTimeout(timer)
          resolve()
        }
        ws.onerror = () => {
          clearTimeout(timer)
          reject(new Error('Failed to open T3 WebSocket connection.'))
        }
      })

      ws.onmessage = (event) => {
        try {
          const decoded = JSON.parse(String(event.data))
          for (const msg of Array.isArray(decoded) ? decoded : [decoded]) {
            if (msg._tag === 'Ping') {
              ws.send(JSON.stringify({ _tag: 'Pong' }))
              continue
            }
            if (msg._tag !== 'Exit') continue
            const call = this.pending.get(msg.requestId)
            if (!call) continue
            clearTimeout(call.timer)
            this.pending.delete(msg.requestId)
            if (msg.exit?._tag === 'Success') call.resolve(msg.exit.value)
            else call.reject(new Error(`${call.tag} failed on T3 backend.`))
          }
        } catch {
          this.failPending('Unrecognized T3 WebSocket frame.')
          ws.close()
        }
      }
      ws.onclose = () => this.failPending('T3 WebSocket connection closed.')
    } catch (error) {
      this.close()
      throw error
    }
  }

  failPending(message) {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer)
      call.reject(new Error(message))
    }
    this.pending.clear()
  }

  close() {
    this.failPending('Connection closed.')
    try {
      this.ws?.close()
    } catch {}
    this.ws = null
    if (this.sessionId) {
      try {
        runT3Cli(['auth', 'session', 'revoke', this.sessionId], { t3Home: this.t3Home })
      } catch {}
      this.sessionId = null
    }
  }

  rpc(tag, payload = {}, timeoutMs = 120_000) {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('T3 WebSocket is not connected.'))
    }
    return new Promise((resolve, reject) => {
      const id = String(++this.seq)
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${tag} timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
      this.pending.set(id, { tag, resolve, reject, timer })
      try {
        ws.send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] }))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  async getProviderCapabilities() {
    const res = await this.rpc('server.getConfig', {}, 20_000)
    const providers = Array.isArray(res?.providers) ? res.providers : []
    return providers
      .filter((p) => p && typeof p.instanceId === 'string')
      .map((p) => {
        const cap = p.nativeSessions && typeof p.nativeSessions === 'object' ? p.nativeSessions : {}
        return {
          instanceId: p.instanceId,
          driver: String(p.driver || p.driverKind || ''),
          name: String(p.displayName || p.instanceId),
          availability: String(p.availability || p.status || 'unknown'),
          canList: cap.canList === true,
          canImport: cap.canLoad === true || cap.canResume === true,
        }
      })
  }

  async importNativeProject(projectId, workspaceRoot) {
    const r = await this.rpc('agentSessions.import', {
      projectId,
      expectedWorkspaceRoot: workspaceRoot,
    })
    return {
      importedCount: Number(r?.importedCount || 0),
      skippedCount: Number(r?.skippedCount || 0),
    }
  }

  async listAcpSessions(instanceId, projectId, cursor) {
    const payload = { instanceId, projectId }
    if (cursor !== undefined) payload.cursor = cursor
    return this.rpc('server.listAcpRegistrySessions', payload, 30_000)
  }

  async importAcpSession({ instanceId, projectId, sessionId, cwd, title }) {
    return this.rpc(
      'server.importAcpRegistrySession',
      { instanceId, projectId, sessionId, cwd, ...(title ? { title } : {}) },
      60_000,
    )
  }

  /**
   * Import all native (Codex, Claude Code) and list-capable ACP (Antigravity, OpenCode, etc.)
   * sessions matching any of the project's roots (primary + tracked folders).
   */
  async importAllForProject(projectId, workspaceRoot, { trackedFolders = [], includeAcp = true } = {}) {
    const roots = new Set([normPath(workspaceRoot), ...trackedFolders.map(normPath)].filter(Boolean))
    const summary = {
      native: { imported: 0, skipped: 0, error: null },
      acp: [],
    }

    try {
      const nat = await this.importNativeProject(projectId, workspaceRoot)
      summary.native.imported = nat.importedCount
      summary.native.skipped = nat.skippedCount
    } catch (err) {
      summary.native.error = String(err?.message || err)
    }

    if (!includeAcp) return summary

    let providers = []
    try {
      providers = await this.getProviderCapabilities()
    } catch {
      return summary
    }

    const acpProviders = providers.filter(
      (p) => p.canList && p.canImport && p.availability !== 'disabled' && p.availability !== 'error',
    )

    for (const prov of acpProviders) {
      const provSummary = {
        instanceId: prov.instanceId,
        name: prov.name,
        imported: 0,
        skipped: 0,
        errors: [],
      }
      try {
        let cursor
        let pages = 0
        do {
          const page = await this.listAcpSessions(prov.instanceId, projectId, cursor)
          pages += 1
          const sessions = Array.isArray(page?.sessions) ? page.sessions : []
          for (const s of sessions) {
            if (!s?.sessionId || !s?.cwd) continue
            if (!roots.has(normPath(s.cwd))) continue
            if (s.importedThreadId) {
              provSummary.skipped += 1
              continue
            }
            try {
              const res = await this.importAcpSession({
                instanceId: prov.instanceId,
                projectId,
                sessionId: s.sessionId,
                cwd: s.cwd,
                title: s.title || undefined,
              })
              if (res?.imported) provSummary.imported += 1
              else provSummary.skipped += 1
            } catch (err) {
              provSummary.errors.push(`${s.sessionId}: ${String(err?.message || err)}`)
            }
          }
          cursor = page?.nextCursor || undefined
        } while (cursor && pages < 10)
      } catch (err) {
        provSummary.errors.push(String(err?.message || err))
      }
      summary.acp.push(provSummary)
    }

    return summary
  }
}
