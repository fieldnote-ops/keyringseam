import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { KeyringCredentialProvider } from '../index.js'

function fakeStore(seed = {}) {
  const values = new Map(Object.entries(seed))
  return {
    async get(ref) { return values.get(ref) },
    async has(ref) { return values.has(ref) },
    async set(ref, value) { values.set(ref, value) },
    async unset(ref) { return values.delete(ref) },
  }
}

async function boot(options = {}) {
  const ctx = new Context()
  const Provider = class extends KeyringCredentialProvider {
    constructor(inner) { super(inner, {}, { platform: 'darwin', env: options.env ?? {}, store: options.store ?? fakeStore() }) }
  }
  const fiber = ctx.plugin(Provider)
  await fiber
  return ctx
}

test('mounts the official credentials seam and resolves the keychain source', async () => {
  const ctx = await boot({ store: fakeStore({ TOKEN: 'stored' }) })
  assert.deepEqual(await ctx.credentials.resolve('TOKEN'), { value: 'stored', source: 'macos-keychain' })
  assert.deepEqual(await ctx.credentials.describe('TOKEN'), { configured: true, source: 'macos-keychain', writable: true })
})

test('keeps the launching environment read-only and highest priority', async () => {
  const ctx = await boot({ env: { TOKEN: 'ambient' }, store: fakeStore({ TOKEN: 'stored' }) })
  assert.deepEqual(await ctx.credentials.resolve('TOKEN'), { value: 'ambient', source: 'env' })
  assert.deepEqual(await ctx.credentials.describe('TOKEN'), { configured: true, source: 'env', writable: false })
  await assert.rejects(ctx.credentials.set('TOKEN', 'next'), /shadows/)
  await assert.rejects(ctx.credentials.unset('TOKEN'), /shadows/)
})

test('emits updates only after committed changes', async () => {
  const ctx = await boot()
  const events = []
  ctx.on('credentials/updated', (ref) => { events.push(ref) })
  await ctx.credentials.set('TOKEN', 'first')
  await ctx.credentials.unset('TOKEN')
  await ctx.credentials.unset('TOKEN')
  assert.deepEqual(events, ['TOKEN', 'TOKEN'])
})
