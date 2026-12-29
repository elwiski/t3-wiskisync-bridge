import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { detectWorkbenches, normalizeTargetName, pickAutoTarget } from '../src/connectors.mjs'
import { runHandoff } from '../src/handoff.mjs'

function makeFixtureEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-v03-'))
  const repoDir = path.join(root, 'demo-app')
  fs.mkdirSync(path.join(repoDir, '.git', 'info'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo App\n', 'utf8')

  const homes = {
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wiskisync: path.join(root, '.t3-wiskisync'),
  }

  // Create synthetic Codex session for repoDir
  const codexSessDir = path.join(homes.codex, 'sessions', '2026', '12', '29')
  fs.mkdirSync(codexSessDir, { recursive: true })
  const codexLines = [
    JSON.stringify({
      timestamp: '2026-12-29T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: 'codex-sess-001', cwd: repoDir },
    }),
    JSON.stringify({
      timestamp: '2026-12-29T10:01:00.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Refactor auth token refresh and add tests' }],
      },
    }),
    JSON.stringify({
      timestamp: '2026-12-29T10:02:00.000Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: 'Refactored refreshToken() in src/auth.js; pending UI polish in Antigravity.',
          },
        ],
      },
    }),
  ]
  fs.writeFileSync(path.join(codexSessDir, 'rollout-codex-001.jsonl'), `${codexLines.join('\n')}\n`, 'utf8')

  // Create synthetic Claude session for repoDir
  const claudeProjDir = path.join(homes.claude, 'projects', 'demo-app')
  fs.mkdirSync(claudeProjDir, { recursive: true })
  const claudeLines = [
    JSON.stringify({
      sessionId: 'claude-sess-001',
      cwd: repoDir,
      timestamp: '2026-12-29T11:00:00.000Z',
      type: 'user',
      message: { role: 'user', content: 'Audit SQL queries for injection risks' },
    }),
    JSON.stringify({
      sessionId: 'claude-sess-001',
      cwd: repoDir,
      timestamp: '2026-12-29T11:03:00.000Z',
      type: 'assistant',
      message: { role: 'assistant', content: 'All queries parameterized. Zero SQLi issues found.' },
    }),
  ]
  fs.writeFileSync(path.join(claudeProjDir, 'claude-sess-001.jsonl'), `${claudeLines.join('\n')}\n`, 'utf8')

  // Create synthetic Orca & Antigravity directories
  fs.mkdirSync(path.join(root, '.orca'), { recursive: true })
  fs.mkdirSync(path.join(homes.gemini, 'antigravity'), { recursive: true })

  return { root, repoDir, homes }
}

test('detectWorkbenches discovers installed agents/ADEs and pickAutoTarget prefers running native API', () => {
  const { root, homes } = makeFixtureEnv()
  try {
    const workbenches = detectWorkbenches({
      homes,
      env: {
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'test-csrf',
      },
      probeCli: (cmd) => (cmd === 'codex' || cmd === 'claude' ? `/usr/bin/${cmd}` : null),
    })

    const byId = new Map(workbenches.map((w) => [w.id, w]))
    assert.equal(byId.get('antigravity').running, true)
    assert.equal(byId.get('antigravity').writeMode, 'native-api')
    assert.equal(byId.get('orca').installed, true)
    assert.equal(byId.get('codex').installed, true)
    assert.equal(byId.get('claude').installed, true)
    assert.equal(byId.get('portable').installed, true)
    assert.equal(pickAutoTarget(workbenches), 'antigravity')
    assert.equal(normalizeTargetName('agy'), 'antigravity')
    assert.equal(normalizeTargetName('paradev'), 'superset')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('2-layer handoff: Codex -> Antigravity delivers compact Layer-1 brief via ConversationService API and archives Layer-2', async () => {
  const { root, repoDir, homes } = makeFixtureEnv()
  try {
    let capturedReq = null
    const mockFetch = async (url, init) => {
      capturedReq = { url, headers: init.headers, body: JSON.parse(init.body) }
      return {
        ok: true,
        status: 200,
        json: async () => ({ conversation: { conversationId: 'agy-conv-999' } }),
      }
    }

    const res = await runHandoff({
      projectDir: repoDir,
      from: 'codex',
      to: 'antigravity',
      model: 'pro',
      apply: true,
      homes,
      env: {
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:5387',
        ANTIGRAVITY_CSRF_TOKEN: 'tok-abc',
        ANTIGRAVITY_PROJECT_ID: 'proj-42',
      },
      fetchFn: mockFetch,
    })

    assert.equal(res.mode, 'apply')
    assert.equal(res.from, 'Codex')
    assert.equal(res.to, 'antigravity')
    assert.equal(res.selectedCount, 1)
    assert.equal(res.delivery.delivered, true)
    assert.equal(res.delivery.method, 'antigravity-conversation-api')
    assert.equal(res.delivery.conversationId, 'agy-conv-999')

    // Verify exact Antigravity ConversationService request contract
    assert.equal(capturedReq.url, 'http://127.0.0.1:5387/product.v1.ConversationService/CreateConversation')
    assert.equal(capturedReq.headers['Connect-Protocol-Version'], '1')
    assert.equal(capturedReq.headers['x-antigravity-csrf-token'], 'tok-abc')
    assert.equal(capturedReq.body.projectId, 'proj-42')
    assert.equal(capturedReq.body.model, 'pro')
    assert.deepEqual(capturedReq.body.tags, ['wiskisync', 'handoff'])
    assert.match(capturedReq.body.prompt[0].text, /Layer 2 Full Archive/)
    assert.match(capturedReq.body.prompt[0].text, /Refactored refreshToken/)

    // Verify Layer 1 + Layer 2 files exist and are git-excluded
    assert.equal(fs.existsSync(res.layer1.file), true)
    assert.equal(fs.existsSync(res.layer2.markdownFile), true)
    assert.equal(fs.existsSync(res.layer2.jsonFile), true)
    const canonical = JSON.parse(fs.readFileSync(res.layer2.jsonFile, 'utf8'))
    assert.equal(canonical.schema, 'wiskisync.handoff.v1')
    assert.equal(canonical.threads.length, 1)
    const exclude = fs.readFileSync(path.join(repoDir, '.git', 'info', 'exclude'), 'utf8')
    assert.match(exclude, /\.wiskisync\//)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('2-layer handoff: Claude -> Codex CLI and All -> Orca portable work without mutating originals', async () => {
  const { root, repoDir, homes } = makeFixtureEnv()
  try {
    const toCodex = await runHandoff({
      projectDir: repoDir,
      from: 'claude',
      to: 'codex',
      apply: true,
      launch: false,
      homes,
      env: {},
    })
    assert.equal(toCodex.from, 'Claude Code')
    assert.equal(toCodex.to, 'codex')
    assert.equal(toCodex.delivery.method, 'agent-cli-handoff')
    assert.match(toCodex.delivery.command, /^codex "Read \.wiskisync\/handoff-latest\.md/)

    const toOrca = await runHandoff({
      projectDir: repoDir,
      from: 'all',
      to: 'orca',
      apply: true,
      homes,
      env: {},
    })
    assert.equal(toOrca.selectedCount, 2)
    assert.equal(toOrca.to, 'orca')
    assert.equal(toOrca.delivery.method, 'portable-bridge')
    assert.match(toOrca.delivery.nextStep, /Open .* in orca/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('CLI detect --json outputs detected workbenches cleanly', () => {
  const cli = path.resolve('bin', 't3-wiskisync.mjs')
  const out = execFileSync(process.execPath, [cli, 'detect', '--json'], { encoding: 'utf8' })
  const parsed = JSON.parse(out)
  assert.ok(Array.isArray(parsed.workbenches))
  assert.ok(parsed.workbenches.some((w) => w.id === 'portable' && w.installed === true))
  assert.ok(parsed.workbenches.some((w) => w.id === 'orca'))
  assert.ok(parsed.workbenches.some((w) => w.id === 'antigravity'))
})
