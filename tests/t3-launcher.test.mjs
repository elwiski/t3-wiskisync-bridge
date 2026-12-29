import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { getT3RuntimeOrigin, parseWindowsShim } from '../src/t3-launcher.mjs'

test('parseWindowsShim handles standalone and T3 Desktop Electron-as-Node shims safely', () => {
  const shimPath = 'C:\\Users\\fixture\\.t3\\bin\\t3.cmd'
  const exe = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\T3 Code (Beta).exe'
  const asar = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\resources\\server.asar'
  const asarBin = `${asar}\\apps\\server\\dist\\bin.mjs`
  const unpackedBin = 'C:\\Users\\fixture\\AppData\\Local\\Programs\\t3code\\bin.mjs'
  const existing = new Set([exe, asar, unpackedBin])
  const isFile = (p) => existing.has(p)

  assert.deepEqual(parseWindowsShim(`@echo off\r\n"${exe}" %*\r\n`, shimPath, isFile), {
    command: exe,
    args: [],
  })

  const desktopShim = [
    '@echo off',
    'rem Written by T3 Code',
    'setlocal EnableExtensions DisableDelayedExpansion',
    `set "T3CODE_CLI_PATH=${shimPath}"`,
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "T3CODE_DESKTOP_CLI_LAUNCHER=1"',
    `"${exe}" "${asarBin}" %*`,
  ].join('\r\n')

  assert.deepEqual(parseWindowsShim(desktopShim, shimPath, isFile), {
    command: exe,
    args: [asarBin],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      T3CODE_CLI_PATH: shimPath,
      T3CODE_DESKTOP_CLI_LAUNCHER: '1',
    },
  })

  // Security rejections
  assert.equal(parseWindowsShim(`@echo off\r\n"${exe}" "${asarBin}" %*\r\n`, shimPath, isFile), undefined)
  assert.equal(parseWindowsShim(desktopShim, shimPath, (p) => p === exe), undefined)
  assert.equal(
    parseWindowsShim(
      `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "${asar}\\..\\evil.mjs" %*\r\n`,
      shimPath,
      isFile,
    ),
    undefined,
  )
  assert.equal(
    parseWindowsShim(
      `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${exe}" "C:\\Users\\fixture\\evil.cmd" %*\r\n`,
      shimPath,
      () => true,
    ),
    undefined,
  )
})

test('getT3RuntimeOrigin allows loopback origins and rejects remote hosts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiskisync-origin-'))
  try {
    const ud = path.join(dir, 'userdata')
    fs.mkdirSync(ud, { recursive: true })
    fs.writeFileSync(path.join(ud, 'server-runtime.json'), JSON.stringify({ origin: 'http://127.0.0.1:4123' }))
    assert.equal(getT3RuntimeOrigin(dir), 'http://127.0.0.1:4123')

    fs.writeFileSync(path.join(ud, 'server-runtime.json'), JSON.stringify({ origin: 'https://evil.example.com' }))
    assert.equal(getT3RuntimeOrigin(dir), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
