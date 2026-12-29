import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  addProjectTask,
  loadProjectTasks,
  moveProjectTask,
  pickNextTask,
} from '../src/tasks.mjs'
import { defaultHomes } from '../src/utils.mjs'
import { launchWorkflow } from '../src/workflow-advisor.mjs'

test('tasks module sorts deterministically, prevents duplicates, and picks next task', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-tasks-'))
  try {
    const a1 = addProjectTask({ projectDir: root, title: 'Polish hero illustrations', priority: 'P2', agent: 'antigravity' })
    assert.equal(a1.created, true)
    assert.equal(a1.task.id, 'T-1')

    const a2 = addProjectTask({ projectDir: root, title: 'Fix Windows t3.cmd launcher security', priority: 'P0', agent: 'claude' })
    assert.equal(a2.created, true)
    assert.equal(a2.task.id, 'T-2')

    // Near-duplicate should be blocked cleanly
    const dup = addProjectTask({ projectDir: root, title: 'Fix Windows t3.cmd launcher security bug', priority: 'P1' })
    assert.equal(dup.created, false)
    assert.equal(dup.duplicateOf.id, 'T-2')

    // Next task picks P0 over P2
    const next1 = pickNextTask(root)
    assert.equal(next1.next.id, 'T-2')

    // Move T-2 to doing -> next resumes T-2
    moveProjectTask({ projectDir: root, id: 'T-2', status: 'doing', agent: 'codex', note: 'Writing unit tests' })
    const next2 = pickNextTask(root)
    assert.equal(next2.next.id, 'T-2')
    assert.equal(next2.next.status, 'doing')

    // Move T-2 to done -> next moves to T-1
    moveProjectTask({ projectDir: root, id: 'T-2', status: 'done' })
    const next3 = pickNextTask(root)
    assert.equal(next3.next.id, 'T-1')

    // Markdown round-trip preserves structure
    const reloaded = loadProjectTasks(root)
    assert.equal(reloaded.tasks.length, 2)
    const raw = fs.readFileSync(reloaded.file, 'utf8')
    assert.match(raw, /## In Progress/)
    assert.match(raw, /## Todo/)
    assert.match(raw, /## Done/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('launchWorkflow builds dry-run Step 1 bundle combining task and merged threads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-launch-'))
  const repo = path.join(root, 'demo-app')
  fs.mkdirSync(repo, { recursive: true })
  const homes = defaultHomes({
    home: root,
    t3: path.join(root, '.t3'),
    claude: path.join(root, '.claude'),
    claudeJson: path.join(root, '.claude.json'),
    codex: path.join(root, '.codex'),
    gemini: path.join(root, '.gemini'),
    wisksync: path.join(root, '.t3-wiskisync'),
  })

  try {
    const res = launchWorkflow({
      goal: 'redesign',
      projectDir: repo,
      taskTitle: 'ELW-17 Mobile UX validation',
      providersOverride: 'antigravity,claude,codex',
      apply: false,
      homes,
    })
    assert.equal(res.mode, 'dry-run')
    assert.equal(res.step1.provider, 'antigravity')
    assert.match(res.threadTitle, /ELW-17 Mobile UX validation/)
    assert.equal(res.t3ThreadId, null)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
