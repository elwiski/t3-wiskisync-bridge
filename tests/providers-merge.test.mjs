import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { mergeThreads } from '../src/merge.mjs'
import { collectProjectThreads } from '../src/providers.mjs'
import { defaultHomes, readHeadTailLines } from '../src/utils.mjs'

function setupSyntheticWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-merge-'))
  const repoA = path.join(root, 'my-app')
  const repoB = path.join(root, 'my-app-old')
  fs.mkdirSync(path.join(repoA, '.git', 'info'), { recursive: true })
  fs.mkdirSync(repoB, { recursive: true })

  const homes = defaultHomes({
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wiskisync: path.join(root, '.t3-wiskisync'),
  })

  // Synthetic Codex session in repoA
  const codexDir = path.join(homes.codex, 'sessions', '2026', '12', '28')
  fs.mkdirSync(codexDir, { recursive: true })
  fs.writeFileSync(
    path.join(codexDir, 'rollout-codex-1.jsonl'),
    [
      JSON.stringify({
        type: 'session_meta',
        timestamp: '2026-12-28T10:00:00Z',
        payload: { id: 'codex-1', cwd: repoA },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-28T10:01:00Z',
        payload: { type: 'message', role: 'user', content: 'Fix auth redirect bug' },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-28T10:02:00Z',
        payload: { type: 'message', role: 'assistant', content: 'Updated callback handler and tests.' },
      }),
    ].join('\n') + '\n',
  )

  // Synthetic Claude Code session in repoB (tracked folder!)
  const claudeDir = path.join(homes.claude, 'projects', 'fixture-proj')
  fs.mkdirSync(claudeDir, { recursive: true })
  fs.writeFileSync(
    path.join(claudeDir, 'claude-1.jsonl'),
    [
      JSON.stringify({
        type: 'user',
        sessionId: 'claude-1',
        cwd: repoB,
        timestamp: '2026-12-28T11:00:00Z',
        message: { content: 'Refactor database pool timeout' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'claude-1',
        cwd: repoB,
        timestamp: '2026-12-28T11:05:00Z',
        message: { content: 'Set pool idleTimeout to 30s and verified.' },
      }),
    ].join('\n') + '\n',
  )

  // Synthetic Claude Code subagent (should be skipped by default)
  const claudeSubDir = path.join(claudeDir, 'claude-1', 'subagents')
  fs.mkdirSync(claudeSubDir, { recursive: true })
  fs.writeFileSync(
    path.join(claudeSubDir, 'agent-sub-1.jsonl'),
    `${JSON.stringify({
      type: 'user',
      sessionId: 'claude-sub-1',
      cwd: repoB,
      timestamp: '2026-12-28T11:06:00Z',
      message: { content: 'Internal subagent prompt' },
    })}\n`,
  )

  // Synthetic Antigravity DB with real workspace_uris + nesting_depth schema
  const agyDir = path.join(homes.gemini, 'antigravity')
  fs.mkdirSync(agyDir, { recursive: true })
  const adb = new DatabaseSync(path.join(agyDir, 'conversation_summaries.db'))
  adb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT, title TEXT, preview TEXT, raw_summary TEXT,
      workspace_uris TEXT, last_modified_time TEXT, nesting_depth INTEGER
    );
  `)
  const uriA = `file:///${repoA.replace(/\\/g, '/')}`
  adb.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?)').run(
    'agy-1',
    'Architecture Review',
    'Reviewed modular bridge design',
    'Reviewed modular bridge design',
    JSON.stringify([uriA]),
    '2026-12-28T12:30:00Z',
    0,
  )
  adb.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?)').run(
    'agy-sub',
    'Nested Subagent',
    'Should be ignored',
    '',
    JSON.stringify([uriA]),
    '2026-12-28T12:31:00Z',
    1,
  )
  adb.close()

  // Synthetic T3 Code SQLite DB with Antigravity thread (real payload_json schema!)
  const t3User = path.join(homes.t3, 'userdata')
  fs.mkdirSync(t3User, { recursive: true })
  const db = new DatabaseSync(path.join(t3User, 'statev2.sqlite'))
  db.exec(`
    CREATE TABLE projection_projects (
      project_id TEXT, title TEXT, workspace_root TEXT, tracked_folders_json TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT, project_id TEXT, title TEXT, default_provider TEXT, provider_instance_id TEXT,
      created_at TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_provider_threads (
      thread_id TEXT, provider TEXT, provider_session_id TEXT, provider_instance_id TEXT, updated_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_messages (
      thread_id TEXT, role TEXT, payload_json TEXT, created_at TEXT
    );
  `)
  db.prepare('INSERT INTO projection_projects VALUES (?,?,?,?,NULL)').run(
    'proj-1',
    'My App',
    repoA,
    JSON.stringify([repoB]),
  )
  db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,NULL,NULL)').run(
    't3-thread-1',
    'proj-1',
    'Design dark theme tokens',
    'antigravity',
    'antigravity',
    '2026-12-28T12:00:00Z',
    '2026-12-28T12:10:00Z',
  )
  db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?,?,?,?,?)').run(
    't3-thread-1',
    'antigravity',
    'agy-sess-1',
    'antigravity',
    '2026-12-28T12:10:00Z',
  )
  db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?,?,?,?)').run(
    't3-thread-1',
    'user',
    JSON.stringify({ text: 'Create warm amber palette for cards' }),
    '2026-12-28T12:01:00Z',
  )
  db.close()

  return { root, repoA, repoB, homes }
}

test('collectProjectThreads and mergeThreads unify Codex, Claude, Antigravity, and T3 cleanly', () => {
  const { root, repoA, repoB, homes } = setupSyntheticWorkspace()
  try {
    const threads = collectProjectThreads([repoA, repoB], homes)
    // 4 main threads (Claude subagent and Antigravity nested subagent filtered out!)
    assert.equal(threads.length, 4)
    const badges = threads.map((t) => t.providerBadge)
    assert.ok(badges.includes('Codex'))
    assert.ok(badges.includes('Claude Code'))
    assert.ok(badges.includes('Antigravity'))
    assert.ok(badges.includes('T3 / Antigravity'))
    assert.equal(threads.some((t) => t.id === 'claude-sub-1' || t.id === 'agy-sub'), false)

    const dry = mergeThreads({
      projectDir: repoA,
      extraDirs: [repoB],
      selector: 'all',
      apply: false,
      homes,
    })
    assert.equal(dry.mode, 'dry-run')
    assert.equal(dry.selectedCount, 4)
    assert.equal(fs.existsSync(dry.outputFile), false)
    assert.match(dry.markdown, /\[Codex\]/)
    assert.match(dry.markdown, /\[Claude Code\]/)
    assert.match(dry.markdown, /\[Antigravity\]/)
    assert.match(dry.markdown, /\[T3 \/ Antigravity\]/)
    assert.match(dry.markdown, /Create warm amber palette for cards/)

    const applied = mergeThreads({
      projectDir: repoA,
      extraDirs: [repoB],
      selector: 'codex:1,claude:1',
      apply: true,
      homes,
    })
    assert.equal(applied.mode, 'apply')
    assert.equal(applied.selectedCount, 2)
    assert.equal(fs.existsSync(applied.outputFile), true)

    // Verify .git/info/exclude hides .t3-wiskisync/
    const exclude = fs.readFileSync(path.join(repoA, '.git', 'info', 'exclude'), 'utf8')
    assert.match(exclude, /\.t3-wiskisync\//)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('readHeadTailLines safely reads large files without loading middle bytes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-large-'))
  try {
    const bigFile = path.join(dir, 'huge.jsonl')
    const headLine = '{"first":true}\n'
    const middle = `${'x'.repeat(1000)}\n`.repeat(400)
    const tailLine = '{"last":true}\n'
    fs.writeFileSync(bigFile, headLine + middle + tailLine)
    const { head, tail } = readHeadTailLines(bigFile, 1024, 1024)
    assert.equal(head[0], '{"first":true}')
    assert.ok(tail.includes('{"last":true}'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
