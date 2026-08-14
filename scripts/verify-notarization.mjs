import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'

const [resultPath, logPath, helperPath] = process.argv.slice(2)
if (!resultPath || !logPath || !helperPath) {
  throw new Error('usage: verify-notarization.mjs <result-json> <log-json> <helper>')
}

const result = JSON.parse(await readFile(resultPath, 'utf8'))
const log = JSON.parse(await readFile(logPath, 'utf8'))
if (result.status !== 'Accepted' || typeof result.id !== 'string' || !result.id) {
  throw new Error('notarytool result is not Accepted')
}
if (log.status !== 'Accepted' || log.statusCode !== 0 || log.jobId !== result.id || log.issues !== null) {
  throw new Error('notarytool log does not prove an issue-free accepted submission')
}

execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', helperPath], { stdio: 'pipe' })
const expected = new Map()
for (const architecture of ['arm64', 'x86_64']) {
  const inspected = spawnSync('/usr/bin/codesign', ['-dvvv', '--arch', architecture, helperPath], { encoding: 'utf8' })
  const rendered = `${inspected.stdout ?? ''}\n${inspected.stderr ?? ''}`
  if (inspected.status !== 0) throw new Error(`could not inspect ${architecture} signature`)
  const match = rendered.match(/^CDHash=([0-9a-f]+)$/m)
  if (!match) throw new Error(`missing ${architecture} CDHash`)
  expected.set(architecture, match[1])
}

if (!Array.isArray(log.ticketContents) || log.ticketContents.length !== expected.size) {
  throw new Error('notary ticket does not contain exactly the two helper slices')
}
for (const ticket of log.ticketContents) {
  if (!ticket.path?.endsWith('/bin/keyringseam-helper')) throw new Error('notary ticket covers an unexpected path')
  if (ticket.digestAlgorithm !== 'SHA-256' || expected.get(ticket.arch) !== ticket.cdhash) {
    throw new Error(`notary ticket CDHash mismatch for ${ticket.arch ?? 'unknown architecture'}`)
  }
  expected.delete(ticket.arch)
}
if (expected.size) throw new Error('notary ticket is missing a helper architecture')

const helperSha256 = createHash('sha256').update(await readFile(helperPath)).digest('hex')
console.log(`Verified accepted Apple notarization ${result.id} for helper SHA-256 ${helperSha256}`)
