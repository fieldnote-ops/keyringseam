import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function signBroker({ identity, entitlements, app, timeoutMs = 120_000 }, { spawnSyncImpl = spawnSync } = {}) {
  if (![identity, entitlements, app].every((value) => typeof value === 'string' && value.length > 0)) {
    throw new Error('signBroker requires identity, entitlements, and app')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
    throw new RangeError('signBroker timeoutMs must be an integer between 1000 and 300000')
  }
  const args = ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', '--entitlements', entitlements, app]
  const result = spawnSyncImpl('/usr/bin/codesign', args, {
    stdio: 'inherit',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  })
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`Developer ID timestamp signing timed out after ${timeoutMs}ms`)
  }
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Developer ID signing failed with status ${result.status}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [identity, entitlements, app] = process.argv.slice(2)
  signBroker({ identity, entitlements, app })
}
