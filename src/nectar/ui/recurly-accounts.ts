import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { NectarError } from '../core'
import type { Input } from '../input'
import { previewRecurlyAccounts } from '../movein/recurly-accounts'
import { RECURLY_ACCOUNTS_FIELD } from '../movein/recurly-accounts-format'
import { fileField, h, hidden, page, table } from './html'

const csvField = () => fileField('Recurly Accounts CSV', RECURLY_ACCOUNTS_FIELD, { required: true, accept: '.csv,text/csv' })

export const recurlyAccountsUpload = () => h`<section class="card" aria-labelledby="recurly-accounts">
  <h2 id="recurly-accounts">Recurly accounts</h2>
  <p class="hint">Download the Accounts CSV from Recurly’s Exports page. Preview which accounts will become Nectar customers.</p>
  <form method="post" action="/app/import/preview" enctype="multipart/form-data" class="columns">
    ${csvField()}<button type="submit">Preview Recurly accounts</button>
  </form></section>`

export async function recurlyAccountsPreviewPage(env: Bindings, actor: Actor, input: Input, url: URL) {
  try {
    const preview = await previewRecurlyAccounts(env, actor, input)
    return page('Recurly accounts preview', actor, h`<h1>Recurly accounts preview</h1>
      <section class="card summary"><dl class="figures">
        <div><dt>Rows</dt><dd>${preview.rows}</dd></div><div><dt>New customers</dt><dd>${preview.newCustomers}</dd></div>
        <div><dt>Already imported</dt><dd>${preview.existingCustomers}</dd></div><div><dt>Duplicate rows</dt><dd>${preview.duplicates}</dd></div>
        <div><dt>Rejected rows</dt><dd>${preview.rejected}</dd></div>
      </dl></section>
      <section class="card"><h2>What moves</h2>
        <p>Nectar uses the company name when present, then the account holder’s name, then the account code. It normalizes the account email and combines the address fields.</p>
        <p>Nectar keeps the CSV digest and mapped customer values. Keep the original CSV for the source details.</p>
        ${preview.omittedColumns.length ? h`<details><summary>CSV columns omitted from customer records</summary>
          <ul>${preview.omittedColumns.map(column => h`<li><code>${column || '(unnamed column)'}</code></li>`)}</ul>
        </details>` : ''}
      </section>
      ${preview.diagnostics.length ? h`<section class="card"><h2>Rows to review</h2>
        ${table(['CSV row', 'Result', 'Detail'], preview.diagnostics.map(item => [item.location?.row, item.severity === 'error' ? 'Rejected' : 'Check', item.message]))}
      </section>` : ''}
      ${preview.customers.length ? h`<section class="card"><h2>Customer records</h2>
        ${table(['CSV row', 'Result', 'Customer ID', 'Name', 'Billing email', 'Address'], preview.customers.map(customer =>
          [customer.row, customer.alreadyImported ? 'Already imported' : 'New customer', customer.externalId, customer.name, customer.billingEmail, customer.address]))}
      </section>` : ''}
      ${preview.newCustomers || preview.existingCustomers ? h`<section class="card"><h2>Apply the preview</h2>
        <p>Choose the same CSV again to apply the reviewed import.</p>
        <form method="post" action="/app/do/import.apply" enctype="multipart/form-data" class="columns">
          ${hidden('returnTo', '/app/import')}${hidden('fingerprint', preview.fingerprint)}${csvField()}
          <button type="submit">Apply this exact move</button>
        </form></section>` : ''}
      <p><a href="/app/import">Back to Move in</a></p>`, { current: '/app/import', url })
  } catch (error) {
    if (!(error instanceof NectarError)) throw error
    return page('Recurly accounts', actor, h`<h1>Recurly accounts</h1>
      <p class="flash error" role="alert">${error.code.replaceAll('_', ' ')}. ${error.detail ? JSON.stringify(error.detail) : ''}</p>
      <p><a href="/app/import">Back to Move in</a></p>`, { current: '/app/import', url, status: error.status })
  }
}
