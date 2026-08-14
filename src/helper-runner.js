import { spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const HELPER_PATH = fileURLToPath(new URL('../bin/keyringseam-helper', import.meta.url))
const MAX_OUTPUT_BYTES = 1_048_576

export class KeychainHelperError extends Error {
  constructor(message, { status, stderr = '' } = {}) {
    super(message)
    this.name = 'KeychainHelperError'
    this.status = status
    this.stderr = stderr
  }
}

function appendBounded(chunks, value, state) {
  state.bytes += value.byteLength
  if (state.bytes > MAX_OUTPUT_BYTES) throw new Error('Keychain helper output exceeded 1 MiB')
  chunks.push(value)
}

export async function runKeychainHelper(request, { timeoutMs = 30_000 } = {}) {
  if (process.platform !== 'darwin') throw new Error('KeyringSeam requires macOS')
  await access(HELPER_PATH, fsConstants.X_OK).catch((error) => {
    throw new KeychainHelperError(`KeyringSeam helper is missing or not executable at ${HELPER_PATH}`, { stderr: error.message })
  })
  const input = JSON.stringify(request)
  return new Promise((resolve, reject) => {
    const child = spawn(HELPER_PATH, [], {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const stdout = []
    const stderr = []
    const stdoutState = { bytes: 0 }
    const stderrState = { bytes: 0 }
    let settled = false
    const finish = (callback) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      callback()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(() => reject(new KeychainHelperError('Keychain helper timed out')))
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      try { appendBounded(stdout, chunk, stdoutState) } catch (error) {
        child.kill('SIGKILL')
        finish(() => reject(error))
      }
    })
    child.stderr.on('data', (chunk) => {
      try { appendBounded(stderr, chunk, stderrState) } catch (error) {
        child.kill('SIGKILL')
        finish(() => reject(error))
      }
    })
    child.once('error', (error) => finish(() => reject(error)))
    child.once('close', (code) => finish(() => {
      const out = Buffer.concat(stdout).toString('utf8').trim()
      const err = Buffer.concat(stderr).toString('utf8')
      if (code !== 0) {
        reject(new KeychainHelperError(`Keychain helper exited with code ${code}`, { stderr: err.slice(-2_000) }))
        return
      }
      let parsed
      try { parsed = JSON.parse(out) } catch {
        reject(new KeychainHelperError('Keychain helper returned invalid JSON', { stderr: err.slice(-2_000) }))
        return
      }
      if (parsed.status !== 0 && parsed.status !== -25300) {
        reject(new KeychainHelperError(`Keychain operation failed with OSStatus ${parsed.status}`, { status: parsed.status }))
        return
      }
      resolve(parsed)
    }))
    child.stdin.end(input)
  })
}

export const keychainHelperPath = HELPER_PATH
