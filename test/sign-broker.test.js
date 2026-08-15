import assert from 'node:assert/strict'
import test from 'node:test'
import { signBroker } from '../scripts/sign-broker.mjs'

const input = {
  identity: 'Developer ID Application: Example (TEAMID)',
  entitlements: '/tmp/entitlements.plist',
  app: '/tmp/Broker.app',
}

test('pins hardened runtime and secure timestamp in broker signing', () => {
  let invocation
  signBroker(input, {
    spawnSyncImpl(command, args, options) {
      invocation = { command, args, options }
      return { status: 0 }
    },
  })
  assert.equal(invocation.command, '/usr/bin/codesign')
  assert.equal(invocation.args.includes('--timestamp'), true)
  assert.equal(invocation.args.includes('--options'), true)
  assert.equal(invocation.args.includes('runtime'), true)
  assert.equal(invocation.args.some((argument) => argument.includes('timestamp=none')), false)
  assert.equal(invocation.options.timeout, 120_000)
  assert.equal(invocation.options.killSignal, 'SIGKILL')
})

test('fails closed on timestamp timeout and signing errors', () => {
  assert.throws(
    () => signBroker(input, { spawnSyncImpl: () => ({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }) }),
    /timestamp signing timed out/,
  )
  assert.throws(
    () => signBroker(input, { spawnSyncImpl: () => ({ status: 1 }) }),
    /signing failed with status 1/,
  )
  assert.throws(() => signBroker({ ...input, identity: '' }), /requires identity/)
})
