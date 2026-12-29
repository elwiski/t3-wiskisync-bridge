import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  CONTEXT_FILENAME,
  runContextSync,
  setupGlobalRules,
  uninstallGlobalRules,
} from '../src/context-sync.mjs'
import { defaultHomes } from '../src/utils.mjs'

test('runContextSync generates AGENT_CONTEXT.md and excludes it in .git/info/exclude', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-ctx-'))
  const repo = path.join(root, 'demo-repo')
  fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true })
  const homes = defaultHomes({
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wiskisync: path.join(root, '.t3-wiskisync'),
  })

  try {
    const res = await runContextSync({ dirs: [repo], apply: true, homes })
    assert.equal(res.projectsSynced, 1)
    assert.equal(res.projects[0].gitExcluded, true)
    const md = fs.readFileSync(path.join(repo, CONTEXT_FILENAME), 'utf8')
    assert.match(md, /Cross-Agent Context: demo-repo/)
    assert.match(md, /## T3 Code Threads/)
    assert.match(md, /## Claude Code Sessions/)
    assert.match(md, /## Codex Sessions/)
    assert.match(md, /## Antigravity Sessions/)

    const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8')
    assert.match(exclude, /AGENT_CONTEXT\.md/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('setupGlobalRules and uninstallGlobalRules preserve existing user rules cleanly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-rules-'))
  const homes = defaultHomes({
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wiskisync: path.join(root, '.t3-wiskisync'),
  })

  try {
    fs.mkdirSync(homes.claude, { recursive: true })
    const claudeMd = path.join(homes.claude, 'CLAUDE.md')
    fs.writeFileSync(claudeMd, '# My Personal Rules\n\nAlways write tests.\n')

    const dry = setupGlobalRules({ apply: false, homes })
    assert.equal(dry.mode, 'dry-run')
    assert.doesNotMatch(fs.readFileSync(claudeMd, 'utf8'), /t3-wiskisync:start/)

    const applied = setupGlobalRules({ apply: true, homes })
    assert.equal(applied.mode, 'apply')
    const afterInstall = fs.readFileSync(claudeMd, 'utf8')
    assert.match(afterInstall, /My Personal Rules/)
    assert.match(afterInstall, /t3-wiskisync:start/)

    // Second run is idempotent
    const second = setupGlobalRules({ apply: true, homes })
    assert.equal(second.changes.every((c) => c.action === 'unchanged'), true)

    // Uninstall restores user text cleanly
    const removed = uninstallGlobalRules({ apply: true, homes })
    assert.equal(removed.changes.every((c) => c.action === 'remove'), true)
    const afterRemove = fs.readFileSync(claudeMd, 'utf8')
    assert.match(afterRemove, /My Personal Rules/)
    assert.doesNotMatch(afterRemove, /t3-wiskisync:start/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
