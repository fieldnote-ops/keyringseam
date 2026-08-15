import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const [profilePlist, expectedTeam, expectedBundle, expectedGroup] = process.argv.slice(2)
if (!profilePlist || !expectedTeam || !expectedBundle || !expectedGroup) {
  throw new Error('usage: verify-broker-profile.mjs <profile.plist> <team> <bundle> <access-group>')
}

const extract = (key, format) => execFileSync('/usr/bin/plutil', ['-extract', key, format, '-o', '-', profilePlist], { encoding: 'utf8' }).trim()
const entitlements = JSON.parse(extract('Entitlements', 'json'))
const expectedApplication = `${expectedTeam}.${expectedBundle}`
const expiresAt = new Date(extract('ExpirationDate', 'raw'))
if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date()) {
  throw new Error('provisioning profile is expired or has no valid ExpirationDate')
}
const platforms = JSON.parse(extract('Platform', 'json'))
if (!Array.isArray(platforms) || !platforms.includes('OSX')) {
  throw new Error('provisioning profile is not authorized for macOS')
}
if (entitlements['com.apple.application-identifier'] !== expectedApplication) {
  throw new Error(`profile com.apple.application-identifier must be ${expectedApplication}`)
}
if (entitlements['com.apple.developer.team-identifier'] !== expectedTeam) {
  throw new Error(`profile Team ID must be ${expectedTeam}`)
}
const authorizedGroups = entitlements['keychain-access-groups']
const groupIsAuthorized = Array.isArray(authorizedGroups) && authorizedGroups.some((candidate) =>
  typeof candidate === 'string' && (candidate === expectedGroup
    || (candidate.endsWith('.*') && expectedGroup.startsWith(candidate.slice(0, -1)))))
if (!groupIsAuthorized) {
  throw new Error(`profile does not authorize Keychain access group ${expectedGroup}`)
}
if (entitlements['get-task-allow'] === true || entitlements['com.apple.security.get-task-allow'] === true) {
  throw new Error('distribution provisioning profile must not allow debugger attachment')
}

const entitlementPath = fileURLToPath(new URL('../packaging/KeyringSeamBroker.entitlements', import.meta.url))
const signingEntitlements = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', entitlementPath], { encoding: 'utf8' }))
if (signingEntitlements['com.apple.application-identifier'] !== expectedApplication
  || signingEntitlements['com.apple.developer.team-identifier'] !== expectedTeam
  || !Array.isArray(signingEntitlements['keychain-access-groups'])
  || signingEntitlements['keychain-access-groups'].length !== 1
  || signingEntitlements['keychain-access-groups'][0] !== expectedGroup) {
  throw new Error('signing entitlements do not exactly pin the approved application identity and Keychain group')
}

console.log(`Verified provisioning profile for ${expectedApplication}`)
