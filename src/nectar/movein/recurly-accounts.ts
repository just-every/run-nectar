import type { Bindings } from '../../auth.server'
import { canonicalJson, planD1Import, sha256, type Diagnostic, type SourceRecord } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { requireMember, type Actor } from '../actor'
import { requireBusiness } from '../business'
import { insist, NectarError } from '../core'
import type { Input } from '../input'
import { RECURLY_ACCOUNTS, RECURLY_ACCOUNTS_FIELD, RECURLY_ACCOUNTS_FILE_BYTES, readRecurlyAccounts } from './recurly-accounts-format'
import { applyReviewedImport } from './import'
import { importContext, importSources } from './import-context'
import { existingCustomerImports } from './target'

type Account = ReturnType<typeof readRecurlyAccounts>['accounts'][number]['account']

function customerValue(account: Account, externalId: string) {
  const company = account.account_company_name?.trim()
  const nameFields = ['account_first_name', 'account_last_name'] as const
  const populatedNames = nameFields.filter(field => account[field]?.trim())
  const name = company || populatedNames.map(field => account[field]!.trim()).join(' ') || account.account_code!.trim()
  const billingEmail = account.account_email?.trim().toLowerCase() ?? ''
  const address = [account.account_address1, account.account_address2, account.account_city,
    account.account_state, account.account_postal_code, account.account_country].map(value => value?.trim()).filter(Boolean).join(', ')
  const billTo = account.bill_to?.trim().toLowerCase() ?? ''
  const exemption = account.account_tax_exempt?.trim().toUpperCase() ?? ''
  const declaredExemption = exemption === 'TRUE'
  const value = { externalId, name, billingEmail, address, taxExempt: 0, taxExemptRef: '', providerRef: externalId }
  const issue = account.closed_at?.trim() ? 'Account has a Recurly closure date. Confirm it is open before bringing it in.'
    : billTo === 'parent' ? 'Recurly bills this account to its parent. Set up the payer relationship in Nectar before billing it.'
    : billTo && billTo !== 'self' ? 'Billing recipient must be self, parent or blank.'
    : !billTo && account.parent_account_code?.trim() ? 'This account has a parent and no billing recipient. Export Accounts version 9 to confirm who pays.'
    : billingEmail && (billingEmail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(billingEmail)) ? 'Invalid billing email.'
    : name.length > 160 ? 'Customer name is longer than 160 characters.'
    : address.length > 400 ? 'Address is longer than 400 characters.'
    : exemption && exemption !== 'TRUE' && exemption !== 'FALSE' ? 'Tax exemption must be TRUE, FALSE or blank.' : ''
  return { value, issue, declaredExemption, omittedNames: company ? populatedNames : [] }
}

async function build(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  await requireBusiness(env)
  const file = (await input.file(RECURLY_ACCOUNTS_FIELD, { maxBytes: RECURLY_ACCOUNTS_FILE_BYTES }))!
  const { accounts, omittedColumns } = readRecurlyAccounts(file.bytes)
  const context = importContext(env, actor, importSources.recurly)
  const artifact = 'recurly-accounts.csv', artifactHash = sha256(file.bytes)
  const records: SourceRecord[] = [], diagnostics: Diagnostic[] = []
  const diagnostic = (row: number, severity: Diagnostic['severity'], code: string, message: string) =>
    diagnostics.push({ severity, code, message, location: { artifact, row } })
  const candidates = new Map<string, ({ row: number } & ReturnType<typeof customerValue>)[]>()
  for (const { row, account } of accounts) {
    const code = account.account_code?.trim() ?? ''
    if (!code || code.length > 50 || /[\u0000-\u001f\u007f]/.test(code)) {
      diagnostic(row, 'error', 'ACCOUNT_CODE', 'Missing or invalid Recurly account code.')
      continue
    }
    const externalId = `recurly:${code}`
    const group = candidates.get(externalId) ?? []
    group.push({ row, ...customerValue(account, externalId) })
    candidates.set(externalId, group)
  }

  const wanted = [...candidates.keys()].map(externalId => ({
    externalId,
    id: sha256(`nectar:recurly:customer:${externalId}`).slice(0, 32),
    identity: sourceIdentity(context.destination, context.namespace, 'customer', `customer:${externalId}`),
  }))
  const existing = await existingCustomerImports(env.DB, wanted)
  let newCustomers = 0, existingCustomers = 0, duplicates = 0
  const targets = new Map<string, string>()
  const customers: { row: number; externalId: string; name: string; billingEmail: string; address: string; alreadyImported: boolean }[] = []
  for (const { externalId, id } of wanted) {
    const group = candidates.get(externalId)!, [first, ...rest] = group
    const native = existing.get(externalId)!
    insist(!native.erased, 'erased_import_source', 409, { row: first.row })
    const payloadHash = sha256(canonicalJson(first.value))
    const conflict = rest.some(row => row.issue !== first.issue || row.declaredExemption !== first.declaredExemption || sha256(canonicalJson(row.value)) !== payloadHash)
    const issue = conflict ? 'This account code occurs with conflicting values. Resolve the conflicting rows in Recurly.'
      : first.issue || (native.id && (native.id !== id || !native.source_hash) ? 'This customer ID is already in use in Nectar.'
      : native.source_hash && native.source_hash !== payloadHash ? 'This Recurly account was already imported with different values. Review its Nectar customer record.'
      : native.changed ? 'This Recurly account is already imported and has been edited or used in Nectar. The existing customer will be kept.' : '')
    if (issue) {
      for (const { row } of group) diagnostic(row, 'error', 'ACCOUNT_NOT_IMPORTED', issue)
      continue
    }
    for (const { row } of rest) diagnostic(row, 'warning', 'DUPLICATE_ACCOUNT', 'Duplicate account code and customer fields. This row adds no customer.')
    for (const { row, omittedNames } of group) {
      if (omittedNames.length) diagnostic(row, 'warning', 'ACCOUNT_NAMES_OMITTED',
        `The company name supplies the customer name. ${omittedNames.join(', ')} stay in the source CSV.`)
    }
    duplicates += rest.length
    if (!first.value.billingEmail) diagnostic(first.row, 'warning', 'NO_BILLING_EMAIL', 'Add a billing email before sending invoices.')
    if (first.declaredExemption) diagnostic(first.row, 'warning', 'TAX_EXEMPT', 'Recurly marks this account tax exempt. Verify the certificate and record its reference in Nectar before billing.')
    if (native.id) existingCustomers++
    else newCustomers++
    const { name, billingEmail, address } = first.value
    customers.push({ row: first.row, externalId, name, billingEmail, address, alreadyImported: Boolean(native.id) })
    const sourceId = `customer:${externalId}`
    targets.set(sourceId, id)
    records.push({ namespace: context.namespace, kind: 'customer', sourceId, payload: first.value, payloadHash, artifactHash, location: { artifact, row: first.row } })
  }

  // The source contains just the fields used for customer records. The raw CSV
  // can include arbitrary custom fields and payment metadata, so keep its digest.
  const plan = await planD1Import({ artifacts: [{ name: artifact, sha256: artifactHash, size: file.bytes.length }], records, diagnostics }, {
    version: context.mappingVersion,
    map: source => ({ effects: [{ targetKind: 'customer', targetId: targets.get(source.sourceId)!, value: source.payload }] }),
  }, context)
  const preview = { fingerprint: plan.fingerprint, newCustomers, existingCustomers, duplicates, rows: accounts.length, omittedColumns, customers,
    rejected: diagnostics.filter(item => item.severity === 'error').length, diagnostics: diagnostics.sort((a, b) => a.location!.row! - b.location!.row!) }
  return { plan, context, preview }
}

export async function previewRecurlyAccounts(env: Bindings, actor: Actor, input: Input) {
  return (await build(env, actor, input)).preview
}

export async function applyRecurlyAccounts(env: Bindings, actor: Actor, input: Input) {
  requireMember(actor, 'records')
  const reviewed = input.text('fingerprint', { max: 100 })
  const { plan, context } = await build(env, actor, input)
  insist(plan.fingerprint === reviewed, 'reviewed_fingerprint_changed', 409)
  insist(plan.counts.effects, 'no_recurly_customers_to_import')
  try { return await applyReviewedImport(env, actor, plan, context, reviewed) }
  catch (error) {
    if (error instanceof Error && /IMPORT_SOURCE_ERASED|NATIVE_EDIT_CONFLICT|SOURCE_ID_CONTENT_CONFLICT|TARGET_REVISION_CONFLICT|UNIQUE constraint failed: nc_customers/.test(error.message)) {
      throw new NectarError('recurly_customer_changed', 409)
    }
    throw error
  }
}
