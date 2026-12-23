// Rehearses a whole move from Stripe Billing on the installation this checkout
// runs with `rer dev`: capture, preview, apply, check, undo, apply again, and
// Stripe's own next invoices beside the first ones here, customer by customer.
// It reads Stripe and changes nothing there. See docs/move-in.md.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { capture, missingPermissions } from './stripe-move/capture.mjs'
import { compareNextBills, nextMonth } from './stripe-move/compare.mjs'
import { readKey, withoutKeys } from './stripe-move/key.mjs'
import { localNectar } from './stripe-move/nectar.mjs'
import { splitCapture } from './stripe-move/parts.mjs'
import { applyAll, arrivedIn, partFiles, undoAll } from './stripe-move/rehearse.mjs'
import { comparisonCsv, describeComparison, describePreview } from './stripe-move/report.mjs'
import { stripeReader } from './stripe-move/stripe.mjs'

/** One part stays inside what one request can carry and check; docs/move-in.md has the measurements. */
export const PART = { invoicesPerPart: 250, bytesPerFile: 2_000_000 }
const USAGE = `node scripts/stripe-move.mjs [--untaxed "reason"] [--save FOLDER] [--again] [--live]
node scripts/stripe-move.mjs --subscriptions FILE [--live]

  --subscriptions  only capture a fresh subscriptions list, for the hand-over check
  --untaxed  why the customers Stripe charges no tax are not taxed, in your words
  --save     write the captured files and comparison.csv to a new, private folder
  --again    first undo the Stripe moves already on this local installation
  --live     read your real customers with an rk_live_ key; it is still read-only`

/** The rehearsal itself, given a Stripe reader and a signed-in Nectar. Returns what it found. */
export async function rehearse({ stripe, nectar, untaxed, save, again }, say) {
  const business = await nectar('business')
  if (!business) throw new Error('Set up the company first: its currency, time zone and the tax it charges')
  if (!business.taxReady) throw new Error('Declare the tax the company charges, or that it charges none, in Settings, and confirm it there. Until then no first bill here can be compared with Stripe\'s')
  const earlier = (await nectar('imports')).filter(job => job.kit === 'stripe' && !['undone', 'rolled_back'].includes(job.state))
  if (earlier.length && !again) throw new Error(`This installation already holds ${earlier.length} Stripe ${earlier.length === 1 ? 'move' : 'moves'}. Add --again to undo and rehearse afresh`)
  const missing = await missingPermissions(stripe)
  if (missing.length) throw new Error(`The key may not read everything a move needs. Edit it in Stripe and set:\n  ${missing.join('\n  ')}`)

  say(`Reading Stripe, every list to its end. Company: ${business.currency}, ${business.timezone}`)
  const capturedAt = new Date().toISOString(), files = await capture(stripe, say)
  const parts = splitCapture(files, PART)
  if (save) await writeParts(save, parts, capturedAt, say)
  if (earlier.length) { say('\nUndoing the earlier moves'); await undoAll(nectar, say) }

  say(`\nMoving in${parts.length > 1 ? `, ${parts.length} parts` : ''}`)
  const previews = await applyAll(nectar, parts, { capturedAt, untaxed }, say)
  const first = await nectar('shadow/check')
  say('\nTaking it all back')
  await undoAll(nectar, say)
  const left = (await nectar('shadow/check')).arrived
  if (left.customers || left.subscriptions.length || left.documents.length || left.history.length) throw new Error('Undo left records of the move behind. Do not go on; see More → Move in')
  say('\nMoving in again')
  await applyAll(nectar, parts, { capturedAt, untaxed }, say)
  const check = await nectar('shadow/check'), repeatable = arrivedIn(check) === arrivedIn(first)
  say(repeatable ? '  the same as the first time' : '  NOT the same as the first time')

  const rejected = new Map(previews.flatMap(preview => preview.rejected).map(({ location, reason }) => [location.match(/\(([^()]*)\)$/)?.[1], reason]))
  const rows = await compareNextBills({ stripe, files, check, rejected, timezone: business.timezone }), month = nextMonth(rows, check.asOf)
  if (save) { await writeFile(join(save, 'comparison.csv'), comparisonCsv(rows), { mode: 0o600 }) }
  return { previews, parts: parts.length, check, rows, month, repeatable, previewDoor: await stripe.previewDoor(), stripeRequests: stripe.requests }
}

async function writeParts(folder, parts, capturedAt, say) {
  await mkdir(folder, { mode: 0o700 }).catch(error => { throw new Error(error.code === 'EEXIST' ? `${folder} is already there. Choose a new folder` : `${folder} could not be made`) })
  for (const part of parts) {
    const directory = parts.length > 1 ? join(folder, part.name) : folder
    if (directory !== folder) await mkdir(directory, { mode: 0o700 })
    for (const [name, value] of Object.entries(partFiles(part, capturedAt))) await writeFile(join(directory, `${name}.json`), JSON.stringify(value), { mode: 0o600 })
  }
  say(`  saved in ${folder}: your customers' records, so delete it when the move is done`)
}

async function main() {
  const { values } = parseArgs({ options: { untaxed: { type: 'string' }, save: { type: 'string' }, again: { type: 'boolean' }, subscriptions: { type: 'string' }, live: { type: 'boolean', default: false }, help: { type: 'boolean' } } })
  if (values.help) return console.log(USAGE)
  const say = line => console.log(line)
  if (values.subscriptions) {
    const { subscriptions } = await capture(stripeReader(await readKey(values)), say, ['subscriptions'])
    await writeFile(values.subscriptions, JSON.stringify(subscriptions), { mode: 0o600, flag: 'wx' }).catch(error => { throw new Error(error.code === 'EEXIST' ? `${values.subscriptions} is already there. Choose a new file` : `${values.subscriptions} could not be written`) })
    return say(`Saved in ${values.subscriptions}. Send it to shadow.handover to see who both sides would bill, or neither`)
  }
  const { origin, call } = await localNectar(), stripe = stripeReader(await readKey(values))
  const result = await rehearse({ stripe, nectar: call, ...values }, say)
  for (const line of [...describePreview(result.previews), ...describeComparison(result.rows, result.month, result.check)]) say(line)
  const same = result.rows.filter(row => row.verdict === 'same').length, agreed = same > 0 && result.repeatable && !result.rows.some(row => ['different', 'not compared'].includes(row.verdict))
  say(`\n${agreed ? `Every bill that would move is the same: ${same}.` : !same ? 'No bill was found the same, so nothing is proven yet. Settle what is listed above, then run this again with --again.' : 'Not everything agrees. Settle what is listed above, then run this again with --again.'}`)
  say(`Asked Stripe ${result.stripeRequests} times, previews by ${result.previewDoor ?? 'none'}. Nothing was changed in Stripe. The book is open at ${origin}/app/import?check=yes`)
  process.exitCode = agreed ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main().catch(error => { console.error(withoutKeys(error.message)); process.exitCode = 2 })
