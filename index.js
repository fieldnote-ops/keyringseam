import Schema from '@deepseek-ai/schemastery'
import { Service } from '@deepseek-ai/cordis'
import CredentialProvider, { credentialRef } from '@deepseek-ai/dsh-credentials'
import { createLaunchEnvironmentSnapshot, launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { AgentIsolationBroker } from './src/broker-runner.js'

const DEFAULT_SERVICE = 'org.fieldnote.keyringseam'

function normalizeConfig(config = {}) {
  const service = config.service ?? DEFAULT_SERVICE
  const timeoutMs = config.timeoutMs ?? 30_000
  if (typeof service !== 'string' || Buffer.byteLength(service, 'utf8') < 1 || Buffer.byteLength(service, 'utf8') > 200 || /[\0\r\n]/.test(service)) {
    throw new Error('service must be a non-empty single-line string of at most 200 UTF-8 bytes')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
    throw new Error('timeoutMs must be an integer between 1000 and 120000')
  }
  return { service, timeoutMs }
}

export class MacOSKeychainStore {
  constructor(config = {}, options = {}) {
    this.spec = normalizeConfig(config)
    this.broker = options.broker ?? new AgentIsolationBroker(options)
  }

  async get(ref) {
    const result = await this.broker.request({ operation: 'get', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.found && typeof result.value === 'string' && result.value.length > 0 ? result.value : undefined
  }

  async has(ref) {
    const result = await this.broker.request({ operation: 'has', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.found === true
  }

  async set(ref, value) {
    if (typeof value !== 'string') throw new TypeError('KeyringSeam credential value must be a string')
    if (value.length === 0) throw new Error('KeyringSeam cannot store an empty credential; use unset')
    if (/[\0\r\n]/.test(value)) throw new Error('KeyringSeam v0.1 accepts single-line credentials without NUL bytes')
    if (Buffer.byteLength(value, 'utf8') > 16_384) throw new Error('KeyringSeam accepts credentials of at most 16384 UTF-8 bytes')
    await this.broker.request({ operation: 'set', service: this.spec.service, account: ref, label: `DeepSeek Harness: ${ref}`, value }, { timeoutMs: this.spec.timeoutMs })
  }

  async unset(ref) {
    const result = await this.broker.request({ operation: 'unset', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.deleted === true
  }

  async dispose() {
    await this.broker.dispose()
  }
}

export class KeyringCredentialProvider extends CredentialProvider {
  static Config = Schema.object({
    service: Schema.string().default(DEFAULT_SERVICE),
    timeoutMs: Schema.number().default(30_000),
  })

  constructor(ctx, config = {}, options = {}) {
    super(ctx)
    if ((options.platform ?? process.platform) !== 'darwin') throw new Error('KeyringSeam requires macOS')
    this.launchEnvironment = options.launchEnvironment ?? (options.env === undefined
      ? launchEnvironmentOf(ctx)
      : createLaunchEnvironmentSnapshot([{ source: 'process', values: options.env }]))
    this.store = options.store ?? new MacOSKeychainStore(config, options)
    this.operations = Promise.resolve()
    this.closed = false
  }

  inherited(ref) {
    const entry = this.launchEnvironment.getFrom(ref, ['process'])
    return entry !== undefined && entry.value.length > 0 ? entry.value : undefined
  }

  dotenvFallback(ref) {
    const entry = this.launchEnvironment.getFrom(ref, ['project-env', 'user-env'])
    return entry !== undefined && entry.value.length > 0 ? entry : undefined
  }

  validateRef(ref) {
    return credentialRef(String(ref))
  }

  async resolve(ref) {
    const validRef = this.validateRef(ref)
    const fromEnv = this.inherited(validRef)
    if (fromEnv !== undefined) return { value: fromEnv, source: 'env' }
    const value = await this.store.get(validRef)
    if (value !== undefined) return { value, source: 'macos-keychain' }
    const fallback = this.dotenvFallback(validRef)
    return fallback === undefined ? undefined : { value: fallback.value, source: fallback.source }
  }

  async describe(ref) {
    const validRef = this.validateRef(ref)
    if (this.inherited(validRef) !== undefined) return { configured: true, source: 'env', writable: false }
    const configured = await this.store.has(validRef)
    if (configured) return { configured: true, source: 'macos-keychain', writable: true }
    const fallback = this.dotenvFallback(validRef)
    return fallback === undefined
      ? { configured: false, writable: true }
      : { configured: true, source: fallback.source, writable: true }
  }

  async *[Service.init]() {
    yield async () => {
      this.closed = true
      await this.operations
      await this.store.dispose?.()
    }
  }

  enqueue(operation) {
    const task = this.operations.then(operation)
    this.operations = task.then(() => undefined, () => undefined)
    return task
  }

  assertWritable(ref, verb) {
    if (this.closed) throw new Error(`KeyringSeam is disposed: cannot ${verb} "${ref}"`)
    if (this.inherited(ref) !== undefined) throw new Error(`KeyringSeam cannot ${verb} "${ref}" while the launching environment shadows it`)
  }

  async set(ref, value) {
    const validRef = this.validateRef(ref)
    if (typeof value !== 'string') throw new TypeError('KeyringSeam credential value must be a string')
    this.assertWritable(validRef, 'set')
    await this.enqueue(async () => {
      this.assertWritable(validRef, 'set')
      await this.store.set(validRef, value)
      this.notifyUpdated(validRef)
    })
  }

  async unset(ref) {
    const validRef = this.validateRef(ref)
    this.assertWritable(validRef, 'unset')
    await this.enqueue(async () => {
      this.assertWritable(validRef, 'unset')
      if (await this.store.unset(validRef)) this.notifyUpdated(validRef)
    })
  }
}

export const name = 'keyringseam'
export default KeyringCredentialProvider
export { AgentIsolationBroker, KeyringBrokerError, keyringBrokerPath } from './src/broker-runner.js'
