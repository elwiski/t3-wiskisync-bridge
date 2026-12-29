import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { detectWorkbenches } from '../src/connectors.mjs'
import { runHandoff } from '../src/handoff.mjs'
import { loadOrcaProjects, loadOrcaSessions, stripAnsi } from '../src/orca.mjs'
import { collectProjectThreads } from '../src/providers.mjs'

function makeOrcaFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-orca-'))
  const repoDir = path.join(root, 'my-orca-repo')
  fs.mkdirSync(path.join(repoDir, '.git', 'info'), { recursive: true })

  const orcaDir = path.join(root, 'orca-appdata')
  const profileDir = path.join(orcaDir, 'profiles', 'local-default')
  fs.mkdirSync(profileDir, { recursive: true })

  fs.writeFileSync(
    path.join(orcaDir, 'orca-profile-index.json'),
    JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'local-default',
      profiles: [{ id: 'local-default', name: 'Personal' }],
    }),
    'utf8',
  )

  const repoPathSlash = repoDir.replace(/\\/g, '/')
  const wtKey = `repo-1::${repoPathSlash}`
  const ptyId = `${wtKey}@@abc12345`

  fs.writeFileSync(
    path.join(profileDir, 'orca-data.json'),
    JSON.stringify({
      schemaVersion: 1,
      repos: [{ id: 'repo-1', path: repoPathSlash, displayName: 'my-orca-repo', kind: 'git' }],
      worktreeMeta: {
        [wtKey]: {
          displayName: 'Auth Refactor',
          comment: 'Migrating OAuth token handler to PKCE',
          linkedLinearIssue: 'ELW-99',
          lastActivityAt: Date.parse('2026-12-29T12:00:00.000Z'),
        },
      },
      workspaceSession: {
        tabsByWorktree: {
          [wtKey]: [
            {
              id: 'orca-tab-1',
              ptyId,
              worktreeId: wtKey,
              title: 'claude',
              customTitle: 'PKCE Auth Session',
              createdAt: Date.parse('2026-12-29T11:30:00.000Z'),
            },
          ],
        },
      },
    }),
    'utf8',
  )

  const termDir = path.join(orcaDir, 'terminal-history', encodeURIComponent(ptyId))
  fs.mkdirSync(termDir, { recursive: true })
  fs.writeFileSync(
    path.join(termDir, 'meta.json'),
    JSON.stringify({ cwd: repoPathSlash, startedAt: '2026-12-29T11:30:00.000Z' }),
    'utf8',
  )
  fs.writeFileSync(
    path.join(termDir, 'checkpoint.json'),
    JSON.stringify({
      snapshotAnsi: '\u001b[32mPASS\u001b[0m tests/oauth.test.mjs (12/12)\r\nReady for UI review in Antigravity\r\n',
    }),
    'utf8',
  )

  const homes = {
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wiskisync: path.join(root, '.t3-wiskisync'),
    orca: orcaDir,
  }
  return { root, repoDir, orcaDir, homes }
}

test('stripAnsi cleans VT100 escape sequences cleanly', () => {
  assert.equal(stripAnsi('\u001b[93mgit\u001b[0m status\r\nok'), 'git status\nok')
})

test('loadOrcaProjects and loadOrcaSessions read real Orca profile + terminal history', () => {
  const { root, repoDir, homes } = makeOrcaFixture()
  try {
    const projects = loadOrcaProjects({ homes })
    assert.equal(projects.length, 1)
    assert.equal(projects[0].title, 'my-orca-repo')
    assert.equal(projects[0].worktrees[0].linkedLinearIssue, 'ELW-99')

    const sessions = loadOrcaSessions({ homes })
    assert.equal(sessions.length, 1)
    assert.equal(sessions[0].source, 'orca')
    assert.equal(sessions[0].title, 'PKCE Auth Session')
    assert.match(sessions[0].turns.map((t) => t.text).join('\n'), /Migrating OAuth token handler/)
    assert.match(sessions[0].turns.map((t) => t.text).join('\n'), /PASS tests\/oauth\.test\.mjs/)

    const threads = collectProjectThreads([repoDir], homes)
    assert.equal(threads.length, 1)
    assert.equal(threads[0].ref, 'orca:1')

    const wb = detectWorkbenches({ homes, env: {}, probeCli: () => null })
    const orcaWb = wb.find((w) => w.id === 'orca')
    assert.equal(orcaWb.installed, true)
    assert.equal(orcaWb.canRead, true)
    assert.equal(orcaWb.projectsCount, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('2-layer handoff: Orca -> Antigravity reads Orca session natively and delivers compact brief', async () => {
  const { root, repoDir, homes } = makeOrcaFixture()
  try {
    let payload = null
    const res = await runHandoff({
      projectDir: repoDir,
      from: 'orca',
      to: 'antigravity',
      apply: true,
      homes,
      env: {
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'csrf-123',
      },
      fetchFn: async (_url, init) => {
        payload = JSON.parse(init.body)
        return { ok: true, status: 200, json: async () => ({ conversation: { conversationId: 'agy-from-orca' } }) }
      },
    })

    assert.equal(res.from, 'Orca')
    assert.equal(res.to, 'antigravity')
    assert.equal(res.delivery.conversationId, 'agy-from-orca')
    assert.match(payload.prompt[0].text, /PKCE Auth Session/)
    assert.match(payload.prompt[0].text, /PASS tests\/oauth\.test\.mjs/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
