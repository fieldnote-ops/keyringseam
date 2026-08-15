import assert from 'node:assert/strict'
import test from 'node:test'
import { MacOSKeychainStore } from '../index.js'

test('completes a disposable real-Keychain lifecycle', {
  skip: process.platform !== 'darwin' || process.env.KEYRINGSEAM_REAL_KEYCHAIN !== '1',
}, async () => {
  const service = `org.fieldnote.keyringseam.ci-${process.pid}-${Date.now()}`
  const account = 'KEYRINGSEAM_DISPOSABLE_CI_TOKEN'
  const value = 'disposable-nonsecret-value'
  const store = new MacOSKeychainStore({ service })
  let created = false
  try {
    await store.set(account, value)
    created = true
    assert.equal(await store.get(account), value)
    assert.equal(await store.has(account), true)
    assert.equal(await store.unset(account), true)
    created = false
    assert.equal(await store.has(account), false)
  } finally {
    if (created) await store.unset(account).catch(() => {})
    await store.dispose().catch(() => {})
  }
})
