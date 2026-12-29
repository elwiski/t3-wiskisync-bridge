import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BIN = path.join(ROOT, 'bin', 't3-wiskisync.mjs')

function runCli(...args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    cwd: ROOT,
  })
}

test('CLI --version and --help exit cleanly', () => {
  const v = runCli('--version')
  assert.equal(v.status, 0)
  assert.equal(v.stdout.trim(), '0.2.0')

  const h = runCli('--help')
  assert.equal(h.status, 0)
  assert.match(h.stdout, /t3-wiskisync/)
  assert.match(h.stdout, /merge/)
  assert.match(h.stdout, /unify/)
})

test('CLI unknown command returns structured JSON error', () => {
  const res = runCli('nope-invalid', '--json')
  assert.equal(res.status, 1)
  const parsed = JSON.parse(res.stdout)
  assert.equal(parsed.ok, false)
  assert.match(parsed.error, /Unknown command/)
})
