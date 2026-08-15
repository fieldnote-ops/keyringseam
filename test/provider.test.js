import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { KeyringCredentialProvider } from '../index.js'

function fakeStore(seed = {}) {
  const values = new Map(Object.entries(seed))
  return {
    async get(ref) { return values.get(ref) },
    async has(ref) { return values.has(ref) },
    async set(ref, value) { values.set(ref, value) },
    async unset(ref) { return values.delete(ref) },
    async dispose() {},
  }
}

async function boot(options = {}) {
  const ctx = new Context()
  const Provider = class extends KeyringCredentialProvider {
    constructor(inner) {
      super(inner, {}, {
        platform: 'darwin',
        env: options.env ?? {},
        launchEnvironment: options.launchEnvironment,
        store: options.store ?? fakeStore(),
      })
    }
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

test('preserves project and user dotenv fallbacks below the Keychain', async () => {
  const launchEnvironment = createLaunchEnvironmentSnapshot([
    { source: 'process', values: {} },
    { source: 'project-env', values: { PROJECT_TOKEN: 'project', SHARED_TOKEN: 'project-wins' } },
    { source: 'user-env', values: { USER_TOKEN: 'user', SHARED_TOKEN: 'user-loses' } },
  ])
  const ctx = await boot({ launchEnvironment, store: fakeStore({ PROJECT_TOKEN: 'stored' }) })
  assert.deepEqual(await ctx.credentials.resolve('PROJECT_TOKEN'), { value: 'stored', source: 'macos-keychain' })
  assert.deepEqual(await ctx.credentials.resolve('SHARED_TOKEN'), { value: 'project-wins', source: 'project-env' })
  assert.deepEqual(await ctx.credentials.resolve('USER_TOKEN'), { value: 'user', source: 'user-env' })
  assert.deepEqual(await ctx.credentials.describe('SHARED_TOKEN'), { configured: true, source: 'project-env', writable: true })
})

test('rechecks environment shadowing when a queued write actually runs', async () => {
  let shadowed = false
  let releaseFirst
  let firstStarted
  const firstGate = new Promise((resolve) => { firstStarted = resolve })
  const firstRelease = new Promise((resolve) => { releaseFirst = resolve })
  const writes = []
  const store = {
    async get() {},
    async has() { return false },
    async set(ref, value) {
      writes.push([ref, value])
      if (ref === 'FIRST_TOKEN') {
        firstStarted()
        await firstRelease
      }
    },
    async unset() { return false },
  }
  const launchEnvironment = {
    getFrom(ref, sources) {
      if (shadowed && ref === 'QUEUED_TOKEN' && sources.includes('process')) return { value: 'ambient', source: 'process' }
    },
  }
  const ctx = await boot({ launchEnvironment, store })
  const first = ctx.credentials.set('FIRST_TOKEN', 'first')
  await firstGate
  const queued = ctx.credentials.set('QUEUED_TOKEN', 'queued')
  shadowed = true
  releaseFirst()
  await first
  await assert.rejects(queued, /launching environment shadows/)
  assert.deepEqual(writes, [['FIRST_TOKEN', 'first']])
})

test('drains an in-flight Keychain write before disposal completes', async () => {
  let releaseWrite
  let writeStarted
  const started = new Promise((resolve) => { writeStarted = resolve })
  const release = new Promise((resolve) => { releaseWrite = resolve })
  const store = {
    async get() {},
    async has() { return false },
    async set() {
      writeStarted()
      await release
    },
    async unset() { return false },
    async dispose() {},
  }
  const ctx = await boot({ store })
  const credentials = ctx.credentials
  const write = credentials.set('TOKEN', 'value')
  await started
  let disposed = false
  const disposal = ctx.fiber.dispose().then(() => { disposed = true })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(disposed, false)
  releaseWrite()
  await write
  await disposal
  await assert.rejects(credentials.set('TOKEN', 'next'), /disposed/)
})

test('disposes the broker-backed store with the provider', async () => {
  let disposed = false
  const store = fakeStore()
  store.dispose = async () => { disposed = true }
  const ctx = await boot({ store })
  await ctx.fiber.dispose()
  assert.equal(disposed, true)
})
