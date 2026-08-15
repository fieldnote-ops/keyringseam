import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentIsolationBroker, keyringBrokerPath } from '../index.js'

test('ships an executable broker bundle instead of invoking a Swift toolchain', { skip: process.platform !== 'darwin' }, async () => {
  assert.match(keyringBrokerPath, /\/broker\/KeyringSeamBroker\.app\/Contents\/MacOS\/KeyringSeamBroker$/)
  const broker = new AgentIsolationBroker()
  try {
    const result = await broker.request({
      operation: 'has',
      service: 'org.fieldnote.keyringseam.test',
      account: `ABSENT_${process.pid}`,
    })
    assert.deepEqual({ found: result.found, status: result.status }, { found: false, status: -25300 })
  } finally {
    await broker.dispose()
  }
})
