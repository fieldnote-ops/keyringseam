import { execFileSync, spawnSync } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const app = fileURLToPath(new URL('../broker/KeyringSeamBroker.app', import.meta.url))
const executable = join(app, 'Contents', 'MacOS', 'KeyringSeamBroker')
const embeddedProfile = join(app, 'Contents', 'embedded.provisionprofile')
const expectedTeam = 'TU8DF2JWHF'
const expectedBundle = 'org.fieldnote.keyringseam.broker'
const expectedApplication = `${expectedTeam}.${expectedBundle}`

await access(executable, fsConstants.X_OK)
if (!(await stat(executable)).isFile()) throw new Error('broker executable is not a regular file')
await access(embeddedProfile, fsConstants.R_OK)

const architectures = execFileSync('/usr/bin/lipo', ['-archs', executable], { encoding: 'utf8' }).trim().split(/\s+/).sort()
if (architectures.join(',') !== 'arm64,x86_64') {
  throw new Error(`broker must contain arm64 and x86_64; got ${architectures.join(', ')}`)
}

execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', app], { stdio: 'pipe' })
const inspection = spawnSync('/usr/bin/codesign', ['-dvvv', app], { encoding: 'utf8' })
const details = `${inspection.stdout ?? ''}\n${inspection.stderr ?? ''}`
if (inspection.status !== 0) throw new Error(`could not inspect broker signature: ${details.trim()}`)
for (const requirement of [
  `Identifier=${expectedBundle}`,
  `TeamIdentifier=${expectedTeam}`,
  'Authority=Developer ID Application:',
  'flags=0x10000(runtime)',
  'Timestamp=',
]) {
  if (!details.includes(requirement)) throw new Error(`broker signature is missing ${requirement}`)
}

const temporaryRoot = await mkdtemp(join(tmpdir(), 'keyringseam-profile-check-'))
try {
  const entitlementPlist = join(temporaryRoot, 'entitlements.plist')
  const entitlementsResult = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', entitlementPlist, '--xml', app], { encoding: 'utf8' })
  if (entitlementsResult.status !== 0) throw new Error('could not extract broker entitlements')
  const entitlements = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', entitlementPlist], { encoding: 'utf8' }))
  if (entitlements['com.apple.application-identifier'] !== expectedApplication
    || entitlements['com.apple.developer.team-identifier'] !== expectedTeam
    || JSON.stringify(entitlements['keychain-access-groups']) !== JSON.stringify([expectedApplication])
    || entitlements['get-task-allow'] === true
    || entitlements['com.apple.security.get-task-allow'] === true) {
    throw new Error('broker signature entitlements do not exactly match the approved private identity')
  }

  const decodedProfile = spawnSync('/usr/bin/security', ['cms', '-D', '-i', embeddedProfile], { encoding: 'utf8' })
  if (decodedProfile.status !== 0) throw new Error('could not decode embedded provisioning profile')
  const profilePlist = join(temporaryRoot, 'profile.plist')
  await writeFile(profilePlist, decodedProfile.stdout, { mode: 0o600 })
  execFileSync(process.execPath, [
    join(root, 'scripts', 'verify-broker-profile.mjs'),
    profilePlist,
    expectedTeam,
    expectedBundle,
    expectedApplication,
  ], { stdio: 'pipe' })
} finally {
  await rm(temporaryRoot, { recursive: true, force: true })
}

const metadata = await stat(executable)
const sha256 = (await import('node:crypto')).createHash('sha256').update(await readFile(executable)).digest('hex')
console.log(`Verified ${relative(root, app)} (${architectures.join(' + ')}, ${metadata.size} bytes, SHA-256 ${sha256})`)
