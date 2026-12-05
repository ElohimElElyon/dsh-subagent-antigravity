import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_PROVIDER_NAME,
  buildAgyArgs,
  extractPromptText,
  normalizeConfig,
} from '../src/shared.js'
import {
  NO_START_CAPABILITIES,
  buildChildEnv,
  createAntigravityProvider,
} from '../src/host.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function makeFakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killedWith = []
  child.kill = (sig) => {
    child.killedWith.push(sig)
    queueMicrotask(() => child.emit('close', null, sig))
  }
  return child
}

test('config normalization and agy CLI argument construction stay exact', () => {
  const def = normalizeConfig({})
  assert.equal(def.providerName, DEFAULT_PROVIDER_NAME)
  assert.equal(def.permissionMode, 'auto')
  assert.equal(def.model, undefined)
  assert.deepEqual(def.env, {})
  assert.equal(def.disposeGraceMs, 3000)

  assert.deepEqual(
    buildAgyArgs({ model: 'test-model', permissionMode: 'plan' }, '- inspect repo'),
    ['--output-format', 'text', '--model', 'test-model', '--mode', 'plan', '--print', '- inspect repo'],
  )

  assert.deepEqual(
    buildAgyArgs({ permissionMode: 'bypassPermissions' }, 'fix it'),
    ['--output-format', 'text', '--dangerously-skip-permissions', '--print', 'fix it'],
  )

  assert.equal(
    extractPromptText([{ type: 'text', text: 'Part A' }, { type: 'image' }, { type: 'text', text: 'Part B' }]),
    'Part A\n\nPart B',
  )

  const childEnv = buildChildEnv(
    { CUSTOM_FLAG: '1' },
    { HOME: '/home/test', ANTIGRAVITY_CONVERSATION_ID: 'nested-id', ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1234' },
  )
  assert.equal(childEnv.HOME, '/home/test')
  assert.equal(childEnv.CUSTOM_FLAG, '1')
  assert.equal(childEnv.NO_COLOR, '1')
  assert.equal('ANTIGRAVITY_CONVERSATION_ID' in childEnv, false)
  assert.equal('ANTIGRAVITY_LS_ADDRESS' in childEnv, false)
})

test('provider completes, reports errors without rejecting, and aborts cleanly', async () => {
  const calls = []
  let activeChild = null
  const spawnMock = (bin, args, opts) => {
    calls.push({ bin, args, opts })
    activeChild = makeFakeChild()
    return activeChild
  }

  const provider = createAntigravityProvider({ permissionMode: 'accept-edits' }, spawnMock)
  assert.equal(provider.name, DEFAULT_PROVIDER_NAME)
  assert.deepEqual(provider.capabilities, NO_START_CAPABILITIES)
  assert.equal(provider.inheritsParentContext, false)

  const ac1 = new AbortController()
  const run1 = await provider.start({
    cwd: tmpdir(),
    prompt: [{ type: 'text', text: 'Summarize package.json' }],
    signal: ac1.signal,
  })
  activeChild.stdout.emit('data', 'All good.\n')
  activeChild.emit('close', 0, null)
  const res1 = await run1.result
  assert.equal(res1.stopReason, 'completed')
  assert.deepEqual(res1.output, [{ type: 'text', text: 'All good.' }])
  assert.ok(calls[0].args.includes('accept-edits'))

  const ac2 = new AbortController()
  const run2 = await provider.start({
    cwd: tmpdir(),
    prompt: [{ type: 'text', text: 'Fail task' }],
    signal: ac2.signal,
  })
  activeChild.stderr.emit('data', 'auth expired')
  activeChild.emit('close', 1, null)
  const res2 = await run2.result
  assert.equal(res2.stopReason, 'error')
  assert.match(res2.diagnostic, /auth expired/)

  const ac3 = new AbortController()
  const run3 = await provider.start({
    cwd: tmpdir(),
    prompt: [{ type: 'text', text: 'Long task' }],
    signal: ac3.signal,
  })
  ac3.abort()
  const res3 = await run3.result
  assert.equal(res3.stopReason, 'aborted')
  assert.equal(activeChild.killedWith[0], 'SIGTERM')
  await run3.dispose()
})

test('all files are strict 7-bit ASCII, host-only, and icon.svg matches official 36x36 SVG', () => {
  assert.equal(existsSync(resolve(root, 'src/client.js')), false)
  assert.equal(existsSync(resolve(root, 'lib/client.js')), false)
  assert.equal(existsSync(resolve(root, 'meta')), false)
  const icon = readFileSync(resolve(root, 'icon.svg'), 'utf8')
  assert.match(icon, /viewBox="0 0 36 36"/)
  for (const rel of [
    'package.json', 'cordis.patch.yml', 'icon.svg', 'README.md', 'locale/en.json',
    'scripts/build.mjs', 'src/shared.js', 'src/host.js', 'src/index.js',
    'lib/index.js', 'test/subagent-antigravity.test.mjs',
  ]) {
    const text = readFileSync(resolve(root, rel), 'utf8')
    for (let i = 0; i < text.length; i += 1) {
      assert.ok(text.charCodeAt(i) <= 0x7f, `Non-ASCII byte in ${rel} at offset ${i}`)
    }
  }
})
