import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { receivablesExport } from '../receivables-export'
import { check, field, form, h, page, table } from './html'

function outcome(status: string, error: string | null) {
  if (status === 'published') return 'Published'
  if (status === 'running') return 'In progress'
  if (status === 'paused') return 'Paused after schedule changed'
  if (error === 'export_interrupted') return 'Interrupted · Publication unconfirmed'
  if (error === 'bucket_not_configured') return 'Failed · Bucket settings required'
  if (error === 'bucket_destination_changed') return 'Failed · Restore the destination used for this period'
  if (error === 'bucket_object_conflict') return 'Failed · Another object already uses this key'
  const http = error?.match(/^bucket_(head_)?http_(\d{3})$/)
  if (http) return `Failed · Bucket ${http[1] ? 'lookup' : 'upload'} returned HTTP ${http[2]}`
  return 'Failed · Snapshot or connection error'
}

export async function receivablesExportPage(env: Bindings, actor: Actor, url: URL) {
  const view = await receivablesExport(env, actor)
  return page('Scheduled receivables export', actor, h`
    <p class="crumbs"><a href="/app/reports/ar">Accounts receivable</a></p>
    <h1>Scheduled receivables export</h1>
    <section class="card"><h2>Monthly schedule</h2>
      <p>Publish one JSON snapshot for all billing entities to the installation’s S3-compatible bucket. Nectar labels it with the previous month and ages balances as of the day it captures them, using the billing timezone.</p>
      ${!view.configured ? h`<p>The installation owner needs to configure the S3 destination before you can enable this schedule.</p>` : ''}
      ${form('receivables.export.schedule', '/app/receivables-export', h`
        ${check('Enable monthly receivables export', 'enabled', { checked: view.schedule.enabled })}
        ${field('Day of month', 'day', { type: 'number', value: view.schedule.day, hint: 'Choose a day from 1 to 28.' })}`, 'Save schedule')}
    </section>
    <section class="card"><h2>Export history</h2>
      ${table(['Period', 'Aging date', 'Outcome', 'Attempts', 'Object key'], view.runs.map(run => [
        run.period, run.as_of ?? '—', outcome(run.status, run.error_code), run.attempts, run.object_key ?? '—',
      ]), { empty: 'No export runs yet.' })}
    </section>`, { current: '/app/billing', url })
}
