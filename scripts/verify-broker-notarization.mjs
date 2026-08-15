import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const [resultPath, logPath, appPath] = process.argv.slice(2)
if (!resultPath || !logPath || !appPath) {
  throw new Error('usage: verify-broker-notarization.mjs <result-json> <log-json> <app>')
}

const result = JSON.parse(await readFile(resultPath, 'utf8'))
const log = JSON.parse(await readFile(logPath, 'utf8'))
if (result.status !== 'Accepted' || typeof result.id !== 'string' || result.id.length === 0) {
  throw new Error('notarytool result is not Accepted')
}
if (log.status !== 'Accepted' || log.statusCode !== 0 || log.jobId !== result.id || log.issues !== null) {
  throw new Error('notarytool log does not prove an issue-free accepted submission')
}

execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', appPath], { stdio: 'pipe' })
execFileSync('/usr/bin/xcrun', ['stapler', 'validate', appPath], { stdio: 'pipe' })
const assessment = spawnSync('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', appPath], { encoding: 'utf8' })
if (assessment.status !== 0) {
  throw new Error(`Gatekeeper assessment failed: ${assessment.stdout ?? ''}${assessment.stderr ?? ''}`)
}

const executable = join(appPath, 'Contents', 'MacOS', 'KeyringSeamBroker')
const executableSha256 = createHash('sha256').update(await readFile(executable)).digest('hex')
console.log(`Verified accepted, stapled Apple notarization ${result.id} for broker SHA-256 ${executableSha256}`)
