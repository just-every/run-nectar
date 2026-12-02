import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import rerPackage from '@runeditrun/rer/package.json' with { type: 'json' }

export const rerEntry = fileURLToPath(new URL(rerPackage.bin.rer, import.meta.resolve('@runeditrun/rer/package.json')))
const foregroundArgs = args => args[0] === 'dev' && !args.some(arg => ['--foreground', '--detach', '--stop', '--help'].includes(arg)) ? [...args, '--foreground'] : args

// Drives the public `rer` commands of a checkout. Failures show
// the command's output with dev keys and sign-in tokens redacted.
const env = () => ({ ...process.env, WRANGLER_SEND_METRICS: 'false' })

export const redactCliOutput = output => output
  .replace(/^(RER_OPEN|RER_OWNER_OPEN) [^\n]+/gm, '$1 [redacted]')
  .replace(/(rer-dev=|rer-persona=|token=|RER_DEV_KEY=|MFA_KEY=|PORTAL_KEY=)[^&\s"']+/g, '$1[redacted]')
  .slice(-4000)

export async function command(root, args, { refuse = false } = {}) {
  const started=Date.now()
  let code, output
  // A just-closed local Worker can still be releasing the checkout when the next command starts.
  for (let attempt = 0; attempt < 10; attempt++) {
    const child = spawn(process.execPath, [rerEntry, ...foregroundArgs(args)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: env() })
    output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
    code = await new Promise(resolve => child.once('exit', resolve))
    if (code !== 4 || !output.includes('A local process holds this checkout')) break
    await new Promise(resolve => setTimeout(resolve, 3000))
  }
  if (refuse) assert.notEqual(code, 0, `${args[0]} must refuse`)
  else assert.equal(code, 0, `rer ${args[0]} failed (exit ${code}):\n${redactCliOutput(output)}`)
  console.log(`CLI PASS ${args[0]} ${((Date.now()-started)/1000).toFixed(2)}s`)
  return output
}

/** Starts a managed dev or preview server and waits for RER_READY. */
export async function serving(root, verb, port, extra = []) {
  const child = spawn(process.execPath, [rerEntry, ...foregroundArgs([verb, '--port', String(port), ...extra])], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: env() })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
  let launchError
  child.once('error', error => { launchError = error })
  // RER bounds startup itself and reports either readiness or the failure.
  while (!launchError && child.exitCode === null && child.signalCode === null) {
    if (/^RER_READY \S+$/m.test(output)) {
      return {
        output: () => output,
        open: () => output.match(/RER_OPEN (\S+)/)?.[1],
        async stop() {
          const exited = () => child.exitCode !== null || child.signalCode !== null
          if (exited()) return
          const stopped = new Promise(resolve => child.once('exit', resolve))
          child.kill('SIGTERM')
          // Stop only this owned foreground process if graceful cleanup stalls.
          let forced = false
          const deadline = setTimeout(() => {
            if (exited()) return
            forced = true
            child.kill('SIGKILL')
          }, 30_000)
          try { await stopped } finally { clearTimeout(deadline) }
          if (forced) throw new Error(`${verb} did not stop after SIGTERM`)
        },
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error(`${verb} stopped before readiness (${launchError?.code ?? child.signalCode ?? `exit ${child.exitCode}`}):\n${redactCliOutput(output)}`)
}

export async function devKey(root) {
  return (await readFile(`${root}/.rer/local/dev-key.env`, 'utf8')).trim().split('=')[1]
}

/** Local dev identity: the key-gated one-click owner sign-in `rer dev` serves. */
export async function signIn(origin, key) {
  const entered = await fetch(`${origin}/auth/dev/enter?as=owner&returnTo=%2Fapp`, { redirect: 'manual', headers: { 'x-rer-dev-key': key } })
  assert.equal(entered.status, 303)
  return entered.headers.getSetCookie().map(line => line.split(';')[0]).join('; ')
}
