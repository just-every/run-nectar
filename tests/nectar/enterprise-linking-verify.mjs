// Keep the edition-owned Verify workflow unchanged: test:flows runs these
// independent browser and archive proofs in the second existing shard.
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { run as runVerification } from '../../scripts/verify-app.mjs'

if (process.env.NECTAR_VERIFY_SHARD !== '0') {
  const root = process.cwd()
  const run = (file, args = []) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, file), ...args], { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${file} failed: ${signal ?? code}`)))
  })
  await run('tests/nectar/enterprise-identity-browser.mjs')
  await run('tests/nectar/enterprise-identity-browser.mjs', ['linking'])
  runVerification('NECTAR_TEST_CHECKOUT=1 node tests/nectar/enterprise-linking.mjs archive')
}
