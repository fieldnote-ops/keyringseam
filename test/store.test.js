import assert from 'node:assert/strict'
import test from 'node:test'
import { MacOSKeychainStore } from '../index.js'

function broker(request) {
  return { request, async dispose() {} }
}

test('passes a secret only in the broker request, never an executable argument', async () => {
  const calls = []
  const store = new MacOSKeychainStore({}, { broker: broker(async (request, options) => { calls.push({ request, options }); return { status: 0 } }) })
  await store.set('DEEPSEEK_API_KEY', 'sk-secret')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].request.operation, 'set')
  assert.equal(calls[0].request.value, 'sk-secret')
  assert.equal(JSON.stringify(calls[0].options).includes('sk-secret'), false)
})

test('reads one secret without trimming meaningful spaces', async () => {
  const store = new MacOSKeychainStore({}, { broker: broker(async () => ({ status: 0, found: true, value: '  secret  ' })) })
  assert.equal(await store.get('TOKEN'), '  secret  ')
})

test('treats a missing item as absent', async () => {
  const store = new MacOSKeychainStore({}, { broker: broker(async (request) => request.operation === 'unset' ? { status: -25300, deleted: false } : { status: -25300, found: false }) })
  assert.equal(await store.get('TOKEN'), undefined)
  assert.equal(await store.has('TOKEN'), false)
  assert.equal(await store.unset('TOKEN'), false)
})

test('rejects empty, multiline, NUL, and oversized values before invoking the broker', async () => {
  let calls = 0
  const store = new MacOSKeychainStore({}, { broker: broker(async () => { calls += 1; return { status: 0 } }) })
  await assert.rejects(store.set('TOKEN', ''), /empty/)
  await assert.rejects(store.set('TOKEN', 'line1\nline2'), /single-line/)
  await assert.rejects(store.set('TOKEN', 'line1\0line2'), /NUL/)
  await assert.rejects(store.set('TOKEN', 'x'.repeat(16_385)), /16384/)
  assert.equal(calls, 0)
})

test('validates exported store inputs and service limits in UTF-8 bytes', async () => {
  const store = new MacOSKeychainStore({}, { broker: broker(async () => ({ status: 0 })) })
  await assert.rejects(store.set('TOKEN', 42), /must be a string/)
  assert.throws(
    () => new MacOSKeychainStore({ service: '🔐'.repeat(100) }, { broker: broker(async () => ({ status: 0 })) }),
    /200 UTF-8 bytes/,
  )
  assert.throws(
    () => new MacOSKeychainStore({ timeoutMs: 999 }, { broker: broker(async () => ({ status: 0 })) }),
    /between 1000 and 120000/,
  )
})
