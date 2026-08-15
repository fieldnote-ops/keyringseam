import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const DEFAULT_BROKER_PATH = fileURLToPath(new URL('../broker/KeyringSeamBroker.app/Contents/MacOS/KeyringSeamBroker', import.meta.url))
const MAX_REQUEST_BYTES = 65_536
const MAX_RESPONSE_BYTES = 65_536
const MAX_STDERR_BYTES = 65_536
const ITEM_NOT_FOUND = -25_300

export class KeyringBrokerError extends Error {
  constructor(message, { status, stderr = '' } = {}) {
    super(message)
    this.name = 'KeyringBrokerError'
    this.status = status
    this.stderr = stderr
  }
}

function validateResponse(operation, parsed) {
  const { status } = parsed
  if (operation === 'set') {
    if (status === 0) return parsed
  } else if (operation === 'get') {
    if (status === 0 && parsed.found === true && typeof parsed.value === 'string' && parsed.value.length > 0) return parsed
    if (status === ITEM_NOT_FOUND && parsed.found === false && parsed.value === undefined) return parsed
  } else if (operation === 'has') {
    if (status === 0 && parsed.found === true) return parsed
    if (status === ITEM_NOT_FOUND && parsed.found === false) return parsed
  } else if (operation === 'unset') {
    if (status === 0 && parsed.deleted === true) return parsed
    if (status === ITEM_NOT_FOUND && parsed.deleted === false) return parsed
  }
  delete parsed.value
  if (status !== 0 && status !== ITEM_NOT_FOUND) {
    throw new KeyringBrokerError(`Keyring operation failed with OSStatus ${status}`, { status })
  }
  throw new KeyringBrokerError(`KeyringSeam broker returned an inconsistent ${operation} response`, { status })
}

function encodeFrame(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  if (body.byteLength < 1 || body.byteLength > MAX_REQUEST_BYTES) {
    throw new RangeError('KeyringSeam broker request exceeded 64 KiB')
  }
  const frame = Buffer.allocUnsafe(body.byteLength + 4)
  frame.writeUInt32BE(body.byteLength, 0)
  body.copy(frame, 4)
  body.fill(0)
  return frame
}

function validateRequest(request) {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new TypeError('KeyringSeam broker request must be an object')
  }
  if (!['get', 'has', 'set', 'unset'].includes(request.operation)) {
    throw new TypeError('KeyringSeam broker request has an unsupported operation')
  }
  const probe = Buffer.byteLength(JSON.stringify({ ...request, id: '00000000-0000-0000-0000-000000000000' }), 'utf8')
  if (probe < 1 || probe > MAX_REQUEST_BYTES) {
    throw new RangeError('KeyringSeam broker request exceeded 64 KiB')
  }
}

export class AgentIsolationBroker {
  constructor({
    executablePath = DEFAULT_BROKER_PATH,
    platform = process.platform,
    spawnImpl = spawn,
    accessImpl = access,
  } = {}) {
    this.executablePath = executablePath
    this.platform = platform
    this.spawnImpl = spawnImpl
    this.accessImpl = accessImpl
    this.child = undefined
    this.stdout = Buffer.alloc(0)
    this.stderr = Buffer.alloc(0)
    this.current = undefined
    this.operations = Promise.resolve()
    this.closing = false
  }

  async start({ acceptedBeforeDispose = false } = {}) {
    if (this.platform !== 'darwin') throw new Error('KeyringSeam requires macOS')
    if (this.closing && !acceptedBeforeDispose) throw new KeyringBrokerError('KeyringSeam broker is disposed')
    if (this.child !== undefined) return
    await this.accessImpl(this.executablePath, fsConstants.X_OK).catch((error) => {
      throw new KeyringBrokerError(`KeyringSeam broker is missing or not executable at ${this.executablePath}`, { stderr: error.message })
    })
    const child = this.spawnImpl(this.executablePath, [], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {},
    })
    this.child = child
    this.stdout = Buffer.alloc(0)
    this.stderr = Buffer.alloc(0)
    child.stdout.on('data', (chunk) => this.onStdout(child, chunk))
    child.stderr.on('data', (chunk) => this.onStderr(child, chunk))
    child.stdin.on('error', (error) => this.fail(child, new KeyringBrokerError('KeyringSeam broker stdin failed', { stderr: error.message })))
    child.once('error', (error) => this.fail(child, new KeyringBrokerError('KeyringSeam broker could not start', { stderr: error.message })))
    child.once('close', (code) => {
      if (this.child !== child) return
      this.fail(child, new KeyringBrokerError(`KeyringSeam broker exited with code ${code}`, { stderr: this.stderrText() }))
    })
  }

  stderrText() {
    return this.stderr.toString('utf8').slice(-2_000)
  }

  fail(child, error) {
    if (this.child !== child) return
    this.child = undefined
    child.kill('SIGKILL')
    if (this.current !== undefined) {
      clearTimeout(this.current.timer)
      const { reject } = this.current
      this.current = undefined
      reject(error)
    }
    this.stdout = Buffer.alloc(0)
    this.stderr = Buffer.alloc(0)
  }

  onStderr(child, chunk) {
    if (this.child !== child) return
    if (this.stderr.byteLength + chunk.byteLength > MAX_STDERR_BYTES) {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker stderr exceeded 64 KiB'))
      return
    }
    this.stderr = Buffer.concat([this.stderr, chunk])
  }

  onStdout(child, chunk) {
    if (this.child !== child) return
    if (this.stdout.byteLength + chunk.byteLength > MAX_RESPONSE_BYTES + 4) {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker stdout exceeded 64 KiB'))
      return
    }
    this.stdout = Buffer.concat([this.stdout, chunk])
    if (this.stdout.byteLength < 4) return
    const length = this.stdout.readUInt32BE(0)
    if (length < 1 || length > MAX_RESPONSE_BYTES) {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker returned an invalid frame length'))
      return
    }
    if (this.stdout.byteLength < length + 4) return
    const body = this.stdout.subarray(4, length + 4)
    const remaining = this.stdout.subarray(length + 4)
    if (remaining.byteLength !== 0) {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker returned unsolicited output'))
      return
    }
    let parsed
    try { parsed = JSON.parse(body.toString('utf8')) } catch {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker returned invalid JSON'))
      return
    }
    body.fill(0)
    this.stdout = Buffer.alloc(0)
    if (this.current === undefined || typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
      || parsed.id !== this.current.id || !Number.isInteger(parsed.status)) {
      this.fail(child, new KeyringBrokerError('KeyringSeam broker returned an inconsistent response'))
      return
    }
    clearTimeout(this.current.timer)
    const { operation, resolve, reject } = this.current
    this.current = undefined
    try {
      resolve(validateResponse(operation, parsed))
    } catch (error) {
      reject(error)
    }
  }

  request(request, { timeoutMs = 30_000 } = {}) {
    validateRequest(request)
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
      throw new RangeError('KeyringSeam broker timeoutMs must be an integer between 1 and 120000')
    }
    if (this.closing) throw new KeyringBrokerError('KeyringSeam broker is disposed')
    const task = this.operations.then(() => this.send(request, timeoutMs))
    this.operations = task.then(() => undefined, () => undefined)
    return task
  }

  async send(request, timeoutMs) {
    await this.start({ acceptedBeforeDispose: true })
    const id = randomUUID()
    const frame = encodeFrame({ ...request, id })
    return new Promise((resolve, reject) => {
      const child = this.child
      if (child === undefined) {
        frame.fill(0)
        reject(new KeyringBrokerError('KeyringSeam broker is unavailable'))
        return
      }
      const timer = setTimeout(() => {
        frame.fill(0)
        this.fail(child, new KeyringBrokerError(`KeyringSeam broker timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.current = { id, operation: request.operation, resolve, reject, timer }
      child.stdin.write(frame, (error) => {
        frame.fill(0)
        if (error) this.fail(child, new KeyringBrokerError('KeyringSeam broker request write failed', { stderr: error.message }))
      })
    })
  }

  async dispose({ timeoutMs = 2_000 } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
      throw new RangeError('KeyringSeam broker disposal timeoutMs must be an integer between 1 and 30000')
    }
    this.closing = true
    await this.operations
    const child = this.child
    if (child === undefined) return
    await new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (this.child === child) this.child = undefined
        resolve()
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish()
      }, timeoutMs)
      child.once('close', finish)
      child.stdin.end()
    })
  }
}

export const keyringBrokerPath = DEFAULT_BROKER_PATH
