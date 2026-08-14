import assert from 'node:assert/strict'
import test from 'node:test'
import { keychainHelperPath, runKeychainHelper } from '../index.js'

test('ships an executable helper instead of invoking a Swift toolchain', { skip: process.platform !== 'darwin' }, async () => {
  assert.match(keychainHelperPath, /\/bin\/keyringseam-helper$/)
  const result = await runKeychainHelper({
    operation: 'has',
    service: 'org.fieldnote.keyringseam.test',
    account: `ABSENT_${process.pid}`,
  })
  assert.deepEqual(result, { found: false, status: -25300 })
})
