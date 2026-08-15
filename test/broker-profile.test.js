import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const execFileAsync = promisify(execFile)
const verifier = fileURLToPath(new URL('../scripts/verify-broker-profile.mjs', import.meta.url))

function profile({ expires = '2099-01-01T00:00:00Z', group = 'TU8DF2JWHF.org.fieldnote.keyringseam.broker' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>ExpirationDate</key><date>${expires}</date>
  <key>Platform</key><array><string>OSX</string></array>
  <key>Entitlements</key><dict>
    <key>com.apple.application-identifier</key><string>TU8DF2JWHF.org.fieldnote.keyringseam.broker</string>
    <key>com.apple.developer.team-identifier</key><string>TU8DF2JWHF</string>
    <key>get-task-allow</key><false/>
    <key>keychain-access-groups</key><array><string>${group}</string></array>
  </dict>
</dict></plist>`
}

async function withProfile(contents, callback) {
  const root = await mkdtemp(join(tmpdir(), 'keyringseam-profile-test-'))
  const path = join(root, 'profile.plist')
  await writeFile(path, contents)
  try { return await callback(path) } finally { await rm(root, { recursive: true, force: true }) }
}

function args(path) {
  return [
    verifier,
    path,
    'TU8DF2JWHF',
    'org.fieldnote.keyringseam.broker',
    'TU8DF2JWHF.org.fieldnote.keyringseam.broker',
  ]
}

test('accepts only the expected, unexpired macOS provisioning identity', async () => {
  await withProfile(profile(), async (path) => {
    const result = await execFileAsync(process.execPath, args(path), { encoding: 'utf8' })
    assert.match(result.stdout, /Verified provisioning profile/)
  })
  await withProfile(profile({ group: 'TU8DF2JWHF.*' }), async (path) => {
    const result = await execFileAsync(process.execPath, args(path), { encoding: 'utf8' })
    assert.match(result.stdout, /Verified provisioning profile/)
  })
})

test('rejects expired and wrong-group provisioning profiles', async () => {
  await withProfile(profile({ expires: '2020-01-01T00:00:00Z' }), async (path) => {
    await assert.rejects(execFileAsync(process.execPath, args(path)), /expired or has no valid ExpirationDate/)
  })
  await withProfile(profile({ group: 'TU8DF2JWHF.wrong' }), async (path) => {
    await assert.rejects(execFileAsync(process.execPath, args(path)), /does not authorize Keychain access group/)
  })
})
