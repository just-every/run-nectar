// Preview, apply, check, undo and apply again, through the doors an owner uses.
import { manifestFor } from './capture.mjs'

const asFile = (name, value) => ({ filename: `${name}.json`, type: 'application/json', base64: Buffer.from(JSON.stringify(value)).toString('base64') })

/** The body of a preview or an apply for one part, and the files a person would upload for it. */
export function partFiles(part, capturedAt) {
  return { manifest: manifestFor(part.files, capturedAt, part.manifestExtra), ...part.files }
}

async function finish(nectar, job, say) {
  let answer = job
  while (['queued', 'applying', 'undoing'].includes(answer.state)) answer = await nectar('import.job', { job: answer.job ?? answer.id ?? job.job, action: 'resume' })
  if (!['completed', 'undone'].includes(answer.state)) throw new Error(`The move stopped as "${answer.state}". Open More → Move in to see it`)
  say?.()
  return answer
}

/** Takes back every Stripe move here, the latest first, because later parts use the catalogue of the first. */
export async function undoAll(nectar, say) {
  const jobs = (await nectar('imports')).filter(job => job.kit === 'stripe' && !['undone', 'rolled_back'].includes(job.state))
  for (const job of jobs) {
    if (job.state !== 'completed') await finish(nectar, { job: job.id, state: 'applying' })
  }
  for (const job of jobs) {
    const answer = await nectar('import.job', { job: job.id, action: 'undo' })
    await finish(nectar, { job: job.id, state: answer.state })
  }
  if (jobs.length) say(`  undone: ${jobs.length} ${jobs.length === 1 ? 'move' : 'moves'}`)
  return jobs.length
}

/** Moves every part in. A later part is previewed once the earlier ones are here. */
export async function applyAll(nectar, parts, { capturedAt, untaxed }, say) {
  const previews = []
  for (const [index, part] of parts.entries()) {
    const body = { ...Object.fromEntries(Object.entries(partFiles(part, capturedAt)).map(([name, value]) => [name, asFile(name, value)])), ...(untaxed ? { untaxed_reference: untaxed } : {}) }
    const { carry: _, ...preview } = await nectar('import.preview', body)
    const applied = await nectar('import.apply', { ...body, fingerprint: preview.fingerprint })
    await finish(nectar, applied)
    previews.push(preview)
    say(`  ${parts.length > 1 ? `part ${index + 1} of ${parts.length}: ` : ''}${Object.entries(preview.create).filter(([, n]) => n).map(([kind, n]) => `${n} ${kind.replace('_', ' ')}`).join(', ') || 'nothing new'}${preview.rejected.length ? `; ${preview.rejected.length} not moved` : ''}`)
  }
  return previews
}

/** What arrived, without anything that differs between two moves of the same book. */
export const arrivedIn = check => JSON.stringify([check.arrived, check.summary, ...['ready', 'held', 'ending'].map(group => check[group].map(({ revision: _, ...row }) => row))])
