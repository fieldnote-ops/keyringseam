import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AgentIsolationBroker, KeyringBrokerError } from '../src/broker-runner.js'

const fixturePrefix = `
import { stdin, stdout } from 'node:process'
let input = Buffer.alloc(0)
let sequence = 0
function send(response) {
  if (response === null) return
  const body = Buffer.from(JSON.stringify(response), 'utf8')
  const frame = Buffer.alloc(body.length + 4)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  stdout.write(frame)
}
stdin.on('data', (chunk) => {
  input = Buffer.concat([input, chunk])
  while (input.length >= 4) {
    const length = input.readUInt32BE(0)
    if (input.length < length + 4) return
    const request = JSON.parse(input.subarray(4, length + 4).toString('utf8'))
    input = input.subarray(length + 4)
    sequence += 1
    const response = handle(request, sequence)
    send(response)
  }
})
`

async function withBroker(handlerSource, callback) {
  const root = await mkdtemp(join(tmpdir(), 'keyringseam-broker-test-'))
  const fixture = join(root, 'fixture.mjs')
  await writeFile(fixture, `${fixturePrefix}\nconst handle = ${handlerSource}\n`)
  let spawnOptions
  const broker = new AgentIsolationBroker({
    executablePath: '/fixture/KeyringSeamBroker',
    platform: 'darwin',
    accessImpl: async () => {},
    spawnImpl(_executable, args, options) {
      assert.deepEqual(args, [])
      spawnOptions = { ...options, env: { ...options.env } }
      return spawn(process.execPath, [fixture], options)
    },
  })
  try {
    return await callback(broker, () => spawnOptions)
  } finally {
    await broker.dispose().catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
}

test('keeps one environment-free broker alive and serializes requests', async () => {
  const previous = process.env.KEYRINGSEAM_BROKER_PARENT_ONLY
  process.env.KEYRINGSEAM_BROKER_PARENT_ONLY = 'must-not-cross-the-boundary'
  try {
    await withBroker(`(request, sequence) => ({
      id: request.id,
      status: 0,
      found: true,
      pid: process.pid,
      sequence,
      parentEnvironmentVisible: process.env.KEYRINGSEAM_BROKER_PARENT_ONLY !== undefined,
      argv: process.argv.slice(2),
    })`, async (broker, options) => {
      const [first, second] = await Promise.all([
        broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'FIRST' }),
        broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'SECOND' }),
      ])
      assert.equal(first.pid, second.pid)
      assert.deepEqual([first.sequence, second.sequence], [1, 2])
      assert.equal(first.parentEnvironmentVisible, false)
      assert.deepEqual(first.argv, [])
      assert.deepEqual(options().env, {})
    })
  } finally {
    if (previous === undefined) delete process.env.KEYRINGSEAM_BROKER_PARENT_ONLY
    else process.env.KEYRINGSEAM_BROKER_PARENT_ONLY = previous
  }
})

test('fails closed on timeout and refuses requests after disposal', async () => {
  await withBroker('() => null', async (broker) => {
    await assert.rejects(
      broker.request({ operation: 'get', service: 'org.fieldnote.test', account: 'TOKEN' }, { timeoutMs: 20 }),
      /timed out after 20ms/,
    )
    await broker.dispose()
    assert.throws(
      () => broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'TOKEN' }),
      /disposed/,
    )
  })
})

test('drains requests accepted before disposal and rejects later requests', async () => {
  await withBroker('(request, sequence) => ({ id: request.id, status: 0, found: true, sequence })', async (broker) => {
    const first = broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'FIRST' })
    const second = broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'SECOND' })
    const disposal = broker.dispose()
    assert.throws(
      () => broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'THIRD' }),
      /disposed/,
    )
    assert.deepEqual((await first).sequence, 1)
    assert.deepEqual((await second).sequence, 2)
    await disposal
  })
})

test('rejects mismatched responses and oversized output frames', async () => {
  await withBroker('(request) => ({ id: `${request.id}-wrong`, status: 0 })', async (broker) => {
    await assert.rejects(
      broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'TOKEN' }),
      /inconsistent response/,
    )
  })
  await withBroker(`() => {
    const header = Buffer.alloc(4)
    header.writeUInt32BE(70_000, 0)
    stdout.write(header)
    return null
  }`, async (broker) => {
    await assert.rejects(
      broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'TOKEN' }),
      /invalid frame length/,
    )
  })
})

test('validates transport inputs before launching the broker', async () => {
  let spawned = false
  const broker = new AgentIsolationBroker({
    executablePath: '/unused',
    platform: 'darwin',
    accessImpl: async () => {},
    spawnImpl: () => { spawned = true; throw new Error('must not spawn') },
  })
  assert.throws(() => broker.request(null), /request must be an object/)
  assert.throws(() => broker.request({ operation: 'other' }), /unsupported operation/)
  assert.throws(() => broker.request({ operation: 'has' }, { timeoutMs: 0 }), /between 1 and 120000/)
  assert.throws(
    () => broker.request({ operation: 'set', value: 'x'.repeat(70_000) }),
    (error) => error instanceof RangeError && /exceeded 64 KiB/.test(error.message),
  )
  assert.equal(spawned, false)
})

test('turns native failures into typed errors and rejects inconsistent success shapes', async () => {
  await withBroker('(request) => ({ id: request.id, status: -128, found: false })', async (broker) => {
    await assert.rejects(
      broker.request({ operation: 'get', service: 'org.fieldnote.test', account: 'TOKEN' }),
      (error) => error instanceof KeyringBrokerError && error.status === -128,
    )
  })
  await withBroker('(request) => ({ id: request.id, status: 0, found: false })', async (broker) => {
    await assert.rejects(
      broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'TOKEN' }),
      /inconsistent has response/,
    )
  })
})

test('reports a missing broker as a typed error without spawning', async () => {
  let spawned = false
  const broker = new AgentIsolationBroker({
    executablePath: '/missing/KeyringSeamBroker',
    platform: 'darwin',
    accessImpl: async () => { throw new Error('ENOENT') },
    spawnImpl: () => { spawned = true },
  })
  await assert.rejects(
    broker.request({ operation: 'has', service: 'org.fieldnote.test', account: 'TOKEN' }),
    (error) => error instanceof KeyringBrokerError && /missing or not executable/.test(error.message),
  )
  assert.equal(spawned, false)
})
