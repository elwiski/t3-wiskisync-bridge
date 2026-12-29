import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { defaultHomes } from '../src/utils.mjs'
import {
  detectActiveT3Providers,
  listWorkflowCatalog,
  suggestWorkflow,
} from '../src/workflow-advisor.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BIN = path.join(ROOT, 'bin', 't3-wiskisync.mjs')

test('detectActiveT3Providers reads enabled providerInstances from T3 settings.json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-wf-'))
  try {
    const homes = defaultHomes({
      home: root,
      t3: path.join(root, '.t3'),
      claude: path.join(root, '.claude'),
      claudeJson: path.join(root, '.claude.json'),
      codex: path.join(root, '.codex'),
      gemini: path.join(root, '.gemini'),
      wisksync: path.join(root, '.t3-wiskisync'),
    })
    const ud = path.join(homes.t3, 'userdata')
    fs.mkdirSync(ud, { recursive: true })
    fs.writeFileSync(
      path.join(ud, 'settings.json'),
      JSON.stringify({
        providerInstances: {
          codex: { enabled: true },
          claudeAgent: { enabled: true },
          antigravity: { enabled: true },
          opencode: { enabled: false },
        },
      }),
    )

    const active = detectActiveT3Providers(homes)
    const keys = active.map((a) => a.provider).sort()
    assert.deepEqual(keys, ['antigravity', 'claudeAgent', 'codex'])

    const plan = suggestWorkflow({ goal: 'feature', homes })
    assert.equal(plan.steps.length, 4)
    // Quota balancing spreads steps across at least 3 distinct active providers!
    const used = new Set(plan.steps.map((s) => s.provider))
    assert.ok(used.size >= 3, `Expected >=3 providers used, got: ${[...used].join(', ')}`)
    assert.equal(plan.steps[0].provider, 'antigravity')
    assert.equal(plan.steps[1].provider, 'claudeAgent')
    assert.equal(plan.steps[2].provider, 'codex')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('suggestWorkflow handles single-provider fallback, redesign goal, and --save cleanly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-wf-save-'))
  const repo = path.join(root, 'ui-app')
  fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true })

  try {
    const single = suggestWorkflow({
      goal: 'bugfix',
      providersOverride: 'claude',
      plansOverride: 'claude:max',
    })
    assert.equal(single.activeProviders.length, 1)
    assert.equal(single.steps.every((s) => s.provider === 'claudeAgent'), true)

    const redesign = suggestWorkflow({
      goal: 'redesign',
      projectDir: repo,
      providersOverride: 'antigravity,claude,codex',
      save: true,
    })
    assert.equal(redesign.steps[0].provider, 'antigravity')
    assert.ok(redesign.savedFile && fs.existsSync(redesign.savedFile))
    const exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8')
    assert.match(exclude, /\.t3-wiskisync\//)

    const cat = listWorkflowCatalog()
    assert.ok(cat.goals.some((g) => g.id === 'audit'))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('CLI silences noisy Node SQLite ExperimentalWarning on stderr', () => {
  const res = spawnSync(process.execPath, [BIN, 'workflow', 'list', '--json'], {
    encoding: 'utf8',
    cwd: ROOT,
  })
  assert.equal(res.status, 0)
  assert.doesNotMatch(res.stderr, /ExperimentalWarning/)
  const parsed = JSON.parse(res.stdout)
  assert.ok(Array.isArray(parsed.goals))
})
