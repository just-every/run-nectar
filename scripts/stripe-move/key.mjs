// The restricted Stripe key, for the length of one run. It is held in memory
// only: never an argument (a process list shows those), never printed or saved.
const VARIABLE = 'STRIPE_RESTRICTED_KEY'

/** Text that may quote a key, made safe to show. Stripe itself quotes part of one in its errors. */
export const withoutKeys = text => String(text).replace(/\b(?:sk|rk|pk)_(?:test|live)_[A-Za-z0-9*]+/g, '[key]')

function typed() {
  const { stdin, stderr } = process
  if (!stdin.isTTY) throw new Error(`No key. Run this in a terminal and paste it when asked, or set ${VARIABLE} for this one command.`)
  return new Promise((resolve, reject) => {
    let value = ''
    const done = finish => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', read); stderr.write('\n'); finish() }
    const read = data => {
      for (const letter of data.toString('utf8')) {
        if (letter === '\u0003') return done(() => reject(new Error('Stopped.')))
        if (letter === '\r' || letter === '\n') return done(() => resolve(value))
        if (letter === '\u007f' || letter === '\b') value = value.slice(0, -1)
        else value += letter
      }
    }
    stderr.write('Restricted Stripe key (nothing is shown while you paste): ')
    stdin.setRawMode(true)
    stdin.on('data', read)
    stdin.resume()
  })
}

export async function readKey({ live }) {
  const key = (process.env[VARIABLE] ?? await typed()).trim()
  delete process.env[VARIABLE]
  if (/^sk_/.test(key)) throw new Error('That is a secret key, which can change your Stripe account. Make a restricted key with read permissions only.')
  if (!/^rk_(test|live)_[A-Za-z0-9]+$/.test(key)) throw new Error('That is not a restricted Stripe key. It starts with rk_test_.')
  if (key.startsWith('rk_live_') !== live) throw new Error(live ? '--live was given, and this is a test key.' : 'That key reads your live account. Rehearse with a test key first; add --live when you mean your real customers.')
  return key
}
