import Schema from '@deepseek-ai/schemastery'
import CredentialProvider, { credentialRef } from '@deepseek-ai/dsh-credentials'
import { runKeychainHelper } from './src/helper-runner.js'

const DEFAULT_SERVICE = 'org.fieldnote.keyringseam'

function normalizeConfig(config = {}) {
  const service = config.service ?? DEFAULT_SERVICE
  const timeoutMs = config.timeoutMs ?? 30_000
  if (typeof service !== 'string' || service.length < 1 || service.length > 200 || /[\0\r\n]/.test(service)) {
    throw new Error('service must be a non-empty single-line string of at most 200 characters')
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
    throw new Error('timeoutMs must be an integer between 1000 and 120000')
  }
  return { service, timeoutMs }
}

export class MacOSKeychainStore {
  constructor(config = {}, options = {}) {
    this.spec = normalizeConfig(config)
    this.runner = options.runner ?? runKeychainHelper
  }

  async get(ref) {
    const result = await this.runner({ operation: 'get', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.found && typeof result.value === 'string' && result.value.length > 0 ? result.value : undefined
  }

  async has(ref) {
    const result = await this.runner({ operation: 'has', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.found === true
  }

  async set(ref, value) {
    if (value.length === 0) throw new Error('KeyringSeam cannot store an empty credential; use unset')
    if (/[\0\r\n]/.test(value)) throw new Error('KeyringSeam v0.1 accepts single-line credentials without NUL bytes')
    if (Buffer.byteLength(value, 'utf8') > 16_384) throw new Error('KeyringSeam v0.1 accepts credentials of at most 16384 UTF-8 bytes')
    await this.runner({ operation: 'set', service: this.spec.service, account: ref, label: `DeepSeek Harness: ${ref}`, value }, { timeoutMs: this.spec.timeoutMs })
  }

  async unset(ref) {
    const result = await this.runner({ operation: 'unset', service: this.spec.service, account: ref }, { timeoutMs: this.spec.timeoutMs })
    return result.deleted === true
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
    this.env = options.env ?? process.env
    this.store = options.store ?? new MacOSKeychainStore(config, options)
    this.operations = Promise.resolve()
  }

  envValue(ref) {
    const value = this.env[ref]
    return typeof value === 'string' && value.length > 0 ? value : undefined
  }

  validateRef(ref) {
    return credentialRef(String(ref))
  }

  async resolve(ref) {
    const validRef = this.validateRef(ref)
    const fromEnv = this.envValue(validRef)
    if (fromEnv !== undefined) return { value: fromEnv, source: 'env' }
    const value = await this.store.get(validRef)
    return value === undefined ? undefined : { value, source: 'macos-keychain' }
  }

  async describe(ref) {
    const validRef = this.validateRef(ref)
    if (this.envValue(validRef) !== undefined) return { configured: true, source: 'env', writable: false }
    const configured = await this.store.has(validRef)
    return { configured, ...(configured ? { source: 'macos-keychain' } : {}), writable: true }
  }

  enqueue(operation) {
    const next = this.operations.then(operation, operation)
    this.operations = next.then(() => undefined, () => undefined)
    return next
  }

  async set(ref, value) {
    const validRef = this.validateRef(ref)
    if (typeof value !== 'string') throw new TypeError('KeyringSeam credential value must be a string')
    if (this.envValue(validRef) !== undefined) throw new Error(`KeyringSeam cannot set "${validRef}" while the launching environment shadows it`)
    await this.enqueue(async () => {
      await this.store.set(validRef, value)
      this.notifyUpdated(validRef)
    })
  }

  async unset(ref) {
    const validRef = this.validateRef(ref)
    if (this.envValue(validRef) !== undefined) throw new Error(`KeyringSeam cannot unset "${validRef}" while the launching environment shadows it`)
    await this.enqueue(async () => {
      if (await this.store.unset(validRef)) this.notifyUpdated(validRef)
    })
  }
}

export const name = 'keyringseam'
export default KeyringCredentialProvider
export { KeychainHelperError, keychainHelperPath, runKeychainHelper } from './src/helper-runner.js'
