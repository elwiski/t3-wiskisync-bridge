import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { syncMcpServers } from '../src/mcp-sync.mjs'
import { syncTrustedFolders } from '../src/trust-sync.mjs'
import { defaultHomes } from '../src/utils.mjs'

test('syncTrustedFolders merges Claude and Codex trust lists with backups and idempotency', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-trust-'))
  const projA = path.join(root, 'alpha')
  const projB = path.join(root, 'beta')
  fs.mkdirSync(projA, { recursive: true })
  fs.mkdirSync(projB, { recursive: true })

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
    fs.writeFileSync(
      homes.claudeJson,
      JSON.stringify({
        projects: {
          [projA]: { hasTrustDialogAccepted: true, customSetting: 42 },
        },
      }),
    )
    fs.mkdirSync(homes.codex, { recursive: true })
    const codexToml = path.join(homes.codex, 'config.toml')
    fs.writeFileSync(codexToml, `[projects.'${projB}']\ntrust_level = "trusted"\n`)

    const dry = syncTrustedFolders({ homes, apply: false })
    assert.equal(dry.addToClaude.length, 1)
    assert.equal(dry.addToCodex.length, 1)

    const applied = syncTrustedFolders({ homes, apply: true })
    assert.equal(applied.backups.length, 2)

    // Verify existing fields preserved in Claude JSON
    const cj = JSON.parse(fs.readFileSync(homes.claudeJson, 'utf8'))
    assert.equal(cj.projects[projA].customSetting, 42)
    assert.equal(cj.projects[projB].hasTrustDialogAccepted, true)

    // Verify second run is a clean no-op
    const second = syncTrustedFolders({ homes, apply: false })
    assert.equal(second.addToClaude.length, 0)
    assert.equal(second.addToCodex.length, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('syncMcpServers translates HTTP and stdio servers across JSON and TOML while redacting secrets', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-mcp-'))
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
    fs.writeFileSync(
      homes.claudeJson,
      JSON.stringify({
        mcpServers: {
          knowledge: {
            type: 'http',
            url: 'https://mcp.example.test/mcp',
            headers: { Authorization: 'Bearer super_secret_token_123456' },
          },
        },
      }),
    )
    fs.mkdirSync(homes.codex, { recursive: true })
    fs.writeFileSync(
      path.join(homes.codex, 'config.toml'),
      [
        '[mcp_servers.local_tool]',
        'command = "node"',
        'args = ["server.js"]',
        '',
        '[mcp_servers.local_tool.env]',
        'API_KEY = "sk-fixture-99999999"',
      ].join('\n') + '\n',
    )

    const dry = syncMcpServers({ homes, apply: false })
    assert.deepEqual(dry.addToClaude, ['local_tool'])
    assert.deepEqual(dry.addToCodex, ['knowledge'])
    assert.deepEqual(dry.addToAntigravity.sort(), ['knowledge', 'local_tool'])

    // Verify secret redaction in dry-run catalog output!
    const serialized = JSON.stringify(dry.catalog)
    assert.doesNotMatch(serialized, /super_secret_token_123456/)
    assert.doesNotMatch(serialized, /sk-fixture-99999999/)
    assert.match(serialized, /\*\*\*REDACTED\*\*\*/)

    const applied = syncMcpServers({ homes, apply: true })
    assert.ok(applied.backups.length >= 2)

    const agyCfg = JSON.parse(
      fs.readFileSync(path.join(homes.gemini, 'config', 'mcp_config.json'), 'utf8'),
    )
    assert.equal(agyCfg.mcpServers.knowledge.serverUrl, 'https://mcp.example.test/mcp')
    assert.equal(agyCfg.mcpServers.local_tool.command, 'node')

    // Second run is idempotent
    const second = syncMcpServers({ homes, apply: false })
    assert.equal(second.addToClaude.length, 0)
    assert.equal(second.addToAntigravity.length, 0)
    assert.equal(second.addToCodex.length, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
