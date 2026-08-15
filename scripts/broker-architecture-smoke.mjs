import { spawn } from 'node:child_process'
import { AgentIsolationBroker, keyringBrokerPath } from '../src/broker-runner.js'

const requestedArchitecture = process.argv[2] ?? 'native'
if (!['native', 'arm64', 'x86_64'].includes(requestedArchitecture)) {
  throw new Error('usage: broker-architecture-smoke.mjs [native|arm64|x86_64]')
}

const broker = new AgentIsolationBroker({
  spawnImpl(executable, args, options) {
    if (requestedArchitecture === 'native') return spawn(executable, args, options)
    return spawn('/usr/bin/arch', [`-${requestedArchitecture}`, executable, ...args], options)
  },
})

try {
  const result = await broker.request({
    operation: 'has',
    service: 'org.fieldnote.keyringseam.architecture-smoke',
    account: `ABSENT_${process.pid}_${Date.now()}`,
  })
  if (result.status !== -25_300 || result.found !== false) {
    throw new Error(`unexpected ${requestedArchitecture} broker response`)
  }
  console.log(`Verified ${requestedArchitecture} broker protocol at ${keyringBrokerPath}`)
} finally {
  await broker.dispose().catch(() => {})
}
