import { access, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const helper = fileURLToPath(new URL('../bin/keyringseam-helper', import.meta.url))

await access(helper, fsConstants.X_OK)
const metadata = await stat(helper)
if (!metadata.isFile()) throw new Error('bin/keyringseam-helper is not a regular file')

const architectures = execFileSync('/usr/bin/lipo', ['-archs', helper], { encoding: 'utf8' }).trim().split(/\s+/).sort()
if (architectures.join(',') !== 'arm64,x86_64') {
  throw new Error(`helper must contain arm64 and x86_64; got ${architectures.join(', ')}`)
}

execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', helper], { stdio: 'pipe' })

if (process.env.KEYRINGSEAM_REQUIRE_DEVELOPER_ID === '1') {
  const inspection = spawnSync('/usr/bin/codesign', ['-dvvv', helper], { encoding: 'utf8' })
  const details = `${inspection.stdout ?? ''}\n${inspection.stderr ?? ''}`
  if (inspection.status !== 0) throw new Error(`could not inspect release signature: ${details.trim()}`)
  if (!/Authority=Developer ID Application:/.test(details)) {
    throw new Error('release helper is not signed with a Developer ID Application certificate')
  }
  if (!/flags=.*runtime/.test(details)) throw new Error('release helper is missing Hardened Runtime')
}

console.log(`Verified ${relative(root, helper)} (${architectures.join(' + ')}, ${metadata.size} bytes)`)
