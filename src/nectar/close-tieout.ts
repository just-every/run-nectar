// A native preparation view, never a close or an instruction to move money.
import type { Bindings } from '../auth.server'
import { requireCapability, type Actor } from './actor'
import { balanceSources } from './balance'
import { BALANCE_SQL } from './balance-sql'
import { requireBusiness } from './business'
import { clockInstant } from './clock'
import { all, fingerprint, insist, NectarError, one, type Row } from './core'
import { requireNativeReporting } from './currency'
import { isMonth, localDate } from './dates'
import type { Input } from './input'
import { UNALLOCATED_SQL } from './receivables'
import { nativeRevenueContributions, revenueReport } from './revenue-reports'
import { saveAssuranceProofs } from './assurance'

export const CLOSE_CASH_KIND = 'close_unapplied_cash'
export const CLOSE_LEDGER_KIND = 'close_bad_debt_sync'
export const CLOSE_KINDS = [CLOSE_CASH_KIND, CLOSE_LEDGER_KIND]
export const CLOSE_DEFINITION = 'Current recorded native sources, all in one currency, through the selected month, with their current allocations, credits, returns and posting outcomes. Later human fixes change this preparation basis. Erased customer sources are withdrawn; required anonymous financial custody remains in ordinary reports and archives. This is not a frozen historical balance, bank settlement, provider tax commitment or ledger balance certification. Cash and goodwill remain separate; cash applications are counted once from allocations. A scan only records review cases. Existing financial approval and period-close authority remain required.'

// Refuse a mixed snapshot if an ordinary writer commits while the packet is read.
export const closeSequence = async (env: Bindings) => Number((await one(env, 'SELECT COALESCE(MAX(seq),0) AS seq FROM nc_audit'))!.seq)
const sum = (rows: Row[], field: string) => {
  const result = rows.reduce((n, row) => n + BigInt(row[field] ?? 0), 0n)
  insist(result >= BigInt(Number.MIN_SAFE_INTEGER) && result <= BigInt(Number.MAX_SAFE_INTEGER), 'close_total_out_of_range', 409)
  return Number(result)
}

async function payoutSources(env: Bindings, period: string, timezone: string, currency: string) {
  const end = new Date(`${period}-01T00:00:00Z`)
  const start = end.getTime()
  end.setUTCMonth(end.getUTCMonth() + 1)
  const day = 86_400_000
  const rows = await all(env, `WITH debits AS (
    SELECT account_ref,source_ref,MIN(occurred_at) AS debit_at
    FROM nc_processor_transactions WHERE type='payout' AND payout_ref IS NOT NULL
    GROUP BY account_ref,source_ref HAVING COUNT(*)=1
  ), payouts AS (
    SELECT p.*, COALESCE(d.debit_at,p.observed_at) AS payout_at
    FROM nc_processor_objects p LEFT JOIN debits d ON d.account_ref=p.account_ref AND d.source_ref=p.object_ref
    WHERE p.kind='payout' AND p.currency=?
  )
  SELECT p.account_ref,p.object_ref,p.amount_cents AS payout_cents,p.status AS payout_status,p.code,p.payout_at,
    t.id,t.transaction_ref,t.type,t.amount_cents,t.fee_cents,t.net_cents,t.currency,
    t.type='payout' AND t.source_ref=p.object_ref AS is_debit,
    c.erased_at IS NOT NULL OR EXISTS(SELECT 1 FROM nc_erased_records e WHERE e.record_id IN (t.id,t.customer_id)) AS withdrawn
  FROM payouts p
  LEFT JOIN nc_processor_transactions t ON t.account_ref=p.account_ref
    AND (t.payout_ref=p.object_ref OR (t.payout_ref IS NOT NULL AND t.type='payout' AND t.source_ref=p.object_ref))
  LEFT JOIN nc_customers c ON c.id=t.customer_id
  WHERE p.payout_at>=? AND p.payout_at<?
  ORDER BY p.payout_at,p.account_ref,p.object_ref,t.transaction_ref`, currency, start - day, end.getTime() + day)

  // The UTC window includes both local month boundaries in any billing timezone.
  const groups = new Map<string, { payout: Row; date: string; transactions: Row[] }>()
  for (const row of rows) {
    const key = `${row.account_ref}/${row.object_ref}`
    const group = groups.get(key) ?? { payout: row, date: localDate(row.payout_at, timezone), transactions: [] }
    if (row.id) group.transactions.push(row)
    groups.set(key, group)
  }
  return [...groups.values()].filter(group => group.date.slice(0, 7) === period).map(({ payout, date, transactions }) => {
    const debits = transactions.filter(row => row.is_debit)
    const debit = debits.length === 1 && !debits[0].withdrawn ? debits[0] : undefined
    const itemizedRows = transactions.filter(row => !row.is_debit)
    const members = itemizedRows.filter(row => !row.withdrawn && row.currency === currency)
    const reviewReasons: string[] = []
    if (!debit) reviewReasons.push('A single payout debit could not be verified.')
    else if (debit.currency !== currency || debit.amount_cents !== -payout.payout_cents) reviewReasons.push('The recorded payout amount differs from its processor debit.')

    const manual = payout.code === 'manual_payout_constituents_unavailable'
    const incomplete = members.length !== itemizedRows.length || !members.length
    if (manual) reviewReasons.push('The processor did not supply itemization for this manual payout.')
    else if (incomplete) reviewReasons.push('Some or all payout transactions are unavailable for this packet.')

    const isGross = (row: Row) => ['charge', 'payment'].includes(row.type)
    const isRefund = (row: Row) => ['refund', 'payment_refund'].includes(row.type)
    const itemization = manual || incomplete ? null : {
      grossCents: sum(members.filter(isGross), 'amount_cents'),
      feeCents: sum(members, 'fee_cents'),
      refundCents: 0 - sum(members.filter(isRefund), 'amount_cents'),
      otherCents: sum(members.filter(row => !isGross(row) && !isRefund(row)), 'amount_cents'),
      computedNetCents: sum(members, 'net_cents'),
      differenceCents: sum([...members, { net_cents: -payout.payout_cents }], 'net_cents'),
    }
    if (itemization && itemization.differenceCents !== 0) reviewReasons.push('The itemized net differs from the recorded payout amount.')
    if (payout.payout_status !== 'paid') reviewReasons.push(`The processor reports this payout as ${payout.payout_status.replaceAll('_', ' ')}.`)

    return {
      accountRef: payout.account_ref, payoutRef: payout.object_ref, date,
      href: `/app/processor-events#payout-${payout.account_ref}/${payout.object_ref}`,
      status: reviewReasons.length ? 'needs_review' : 'tied_out', processorStatus: payout.payout_status, reviewReasons,
      payoutCents: payout.payout_cents, netDepositCents: payout.payout_status === 'paid' ? payout.payout_cents : null,
      debit: debit ? { href: `/app/processor-events#${debit.id}`, transactionRef: debit.transaction_ref,
        feeCents: debit.fee_cents, amountCents: debit.amount_cents, currency: debit.currency.toUpperCase() } : null,
      itemization,
      transactions: members.map(row => ({
        href: `/app/processor-events#${row.id}`, transactionRef: row.transaction_ref, type: row.type,
        amountCents: row.amount_cents, feeCents: row.fee_cents, netCents: row.net_cents,
      })),
    }
  })
}

export async function closeTieout(env: Bindings, actor: Actor, selectedPeriod?: string) {
  requireCapability(actor, 'read')
  const configuration = await requireBusiness(env)
  const period = selectedPeriod ?? localDate(clockInstant(env), configuration.timezone).slice(0, 7)
  insist(isMonth(period), 'invalid_period')
  const currency = await requireNativeReporting(env)
  const seq = await closeSequence(env)
  const invoices = await all(env, `SELECT i.id,i.customer_id,i.number,i.issue_date,i.total_cents,i.subtotal_cents,i.tax_cents,i.source_fingerprint,
    ${BALANCE_SQL} AS balance_cents FROM nc_invoices i JOIN nc_customers c ON c.id=i.customer_id
    WHERE i.status='issued' AND i.issue_date<? AND c.erased_at IS NULL ORDER BY i.id`, `${period}-32`)
  const invoiceIds = new Set(invoices.map(row => row.id))
  const payments = await all(env, `SELECT p.id,p.customer_id,p.amount_cents,p.received_on,${UNALLOCATED_SQL} AS unallocated_cents
    FROM nc_payments p JOIN nc_customers c ON c.id=p.customer_id WHERE p.received_on<? AND c.erased_at IS NULL ORDER BY p.id`, `${period}-32`)
  const paymentIds = new Set(payments.map(row => row.id))
  // Include every application of the selected cash, including a later invoice; and
  // every payment applied to the selected debt, including cash received later.
  const allocations = (await all(env, `SELECT a.id,a.payment_id,a.invoice_id,a.amount_cents FROM nc_allocations a
    JOIN nc_payments p ON p.id=a.payment_id JOIN nc_customers c ON c.id=p.customer_id WHERE c.erased_at IS NULL ORDER BY a.id`))
    .filter(row => paymentIds.has(row.payment_id) || invoiceIds.has(row.invoice_id))
  const credits = (await all(env, 'SELECT id,invoice_id,amount_cents,COALESCE(applied_cents,amount_cents) AS applied_cents FROM nc_credit_notes ORDER BY id')).filter(row => invoiceIds.has(row.invoice_id))
  const carried = (await all(env, 'SELECT id,invoice_id,credit_id,amount_cents FROM nc_usage_credit_applications ORDER BY id')).filter(row => invoiceIds.has(row.invoice_id))
  const writeOffs = (await all(env, "SELECT id,invoice_id,amount_cents FROM nc_write_offs WHERE status='executed' ORDER BY id")).filter(row => invoiceIds.has(row.invoice_id))
  const recoveries = (await all(env, 'SELECT id,invoice_id,amount_cents FROM nc_write_off_recoveries ORDER BY id')).filter(row => invoiceIds.has(row.invoice_id))
  const reversals = (await all(env, 'SELECT id,invoice_id,amount_cents FROM nc_processor_reversals ORDER BY id')).filter(row => invoiceIds.has(row.invoice_id))
  const customers = new Set([...invoices, ...payments].map(row => row.customer_id))
  const movements = (await all(env, `SELECT b.id,b.customer_id,b.kind,b.amount_cents,b.grant_id,b.invoice_id,b.payment_id,b.created_at
    FROM nc_balance_entries b JOIN nc_customers c ON c.id=b.customer_id WHERE c.erased_at IS NULL ORDER BY b.id`))

  for (const row of movements) customers.add(row.customer_id)
  const goodwill = movements.filter(row => row.kind === 'goodwill')
  const goodwillApplied = movements.filter(row => row.kind === 'application' && row.grant_id)
  const returns = movements.filter(row => row.kind === 'return' && paymentIds.has(row.payment_id))
  const cashAllocations = allocations.filter(row => paymentIds.has(row.payment_id))
  const invoiceAllocations = allocations.filter(row => invoiceIds.has(row.invoice_id))
  const invoiceGoodwill = goodwillApplied.filter(row => invoiceIds.has(row.invoice_id))

  const debt = {
    issuedCents: sum(invoices, 'total_cents'), creditNotesCents: sum(credits, 'applied_cents'),
    allocatedCents: sum(invoiceAllocations, 'amount_cents'), carriedAppliedCents: sum(carried, 'amount_cents'),
    goodwillAppliedCents: sum(invoiceGoodwill, 'amount_cents'), writeOffCents: sum(writeOffs, 'amount_cents'),
    recoveryCents: sum(recoveries, 'amount_cents'), reversedCents: sum(reversals, 'amount_cents'), reportedCents: sum(invoices, 'balance_cents'),
  }
  const debtComputed = debt.issuedCents - debt.creditNotesCents - debt.allocatedCents - debt.carriedAppliedCents - debt.goodwillAppliedCents - debt.writeOffCents + debt.recoveryCents + debt.reversedCents
  const cash = { receivedCents: sum(payments, 'amount_cents'), allocatedCents: sum(cashAllocations, 'amount_cents'), returnedCents: sum(returns, 'amount_cents'), reportedUnappliedCents: sum(payments, 'unallocated_cents') }
  const cashComputed = cash.receivedCents - cash.allocatedCents - cash.returnedCents
  const balances = []
  for (const customer of [...customers].sort()) {
    const source = await balanceSources(env, customer)
    balances.push({ customer, goodwillCents: source.goodwillCents, carriedCents: source.carriedCents,
      carried: source.carried.map(row => ({ id: row.id, availableCents: row.availableCents })) })
  }
  const credit = { grantedCents: sum(goodwill, 'amount_cents'), appliedCents: sum(goodwillApplied, 'amount_cents'), reportedGoodwillCents: sum(balances, 'goodwillCents'), carriedCents: sum(balances, 'carriedCents') }
  const creditComputed = credit.grantedCents - credit.appliedCents
  const revenueSources = await nativeRevenueContributions(env)
  const billing = (row: Row) => row.kind === 'billing' || row.kind === 'credit-billing'
  const signed = (row: Row) => billing(row) ? row.amountCents : -row.amountCents
  const before = revenueSources.filter(row => row.period < period), during = revenueSources.filter(row => row.period === period)
  const revenue = {
    openingCents: sum(before.map(row => ({ amount: signed(row) })), 'amount'),
    netBillingsCents: sum(during.filter(billing), 'amountCents'),
    recognizedCents: sum(during.filter(row => !billing(row)), 'amountCents'),
    closingCents: sum(revenueSources.filter(row => row.period <= period).map(row => ({ amount: signed(row) })), 'amount'),
  }
  const reported = (await revenueReport(env, actor, new URL(`https://nectar.invalid/?period=${period}`), { nativeActiveOnly: true })).months[0]
  const ledger = (await all(env, `SELECT l.id,l.kind,l.invoice_id,l.customer_id,l.amount_cents,l.status,l.error_code,l.external_ref,l.attempts,l.entries_json
    FROM nc_ledger_postings l JOIN nc_customers c ON c.id=l.customer_id WHERE c.erased_at IS NULL AND l.kind IN ('bad_debt','bad_debt_recovery') ORDER BY l.id`)).filter(row => invoiceIds.has(row.invoice_id))
  const payouts = await payoutSources(env, period, configuration.timezone, currency.toLowerCase())
  const proofs: Row[] = []
  for (const payment of payments) {
    const proof = { kind: CLOSE_CASH_KIND, source: `close:${period}:cash:${payment.id}`, period, customer: payment.customer_id,
      payment: payment.id, amountCents: payment.amount_cents, unappliedCents: payment.unallocated_cents,
      allocations: cashAllocations.filter(row => row.payment_id === payment.id), returns: returns.filter(row => row.payment_id === payment.id),
      category: 'review', cause: 'Recorded received cash is not fully allocated or returned. This is not a failed synchronization.',
      proposedFix: 'An authorized person reviews the received funds and uses the ordinary allocation or governed cash-return door.',
      href: `/app/payments/${payment.id}/receipt`, fixHref: '/app/receivables', mismatch: payment.unallocated_cents > 0 }
    proofs.push({ ...proof, basis: await fingerprint(proof) })
  }
  for (const posting of ledger) {
    const proof = { kind: CLOSE_LEDGER_KIND, source: `close:${period}:ledger:${posting.id}`, period, customer: posting.customer_id,
      posting: posting.id, invoice: posting.invoice_id, amountCents: posting.amount_cents, status: posting.status,
      error: posting.error_code, ledgerRef: posting.external_ref, attempts: posting.attempts,
      category: 'synchronization_failure', cause: 'The existing bad-debt journal has not been synchronized. It is not an unsynced credit note.',
      proposedFix: 'An authorized person repairs the ledger connection and retries this existing journal through its ordinary posting door.',
      href: `/app/invoices/${posting.invoice_id}#write-offs`, fixHref: `/app/invoices/${posting.invoice_id}#write-offs`, mismatch: posting.status !== 'posted' }
    proofs.push({ ...proof, basis: await fingerprint(proof) })
  }
  const totals = { debt: { ...debt, computedCents: debtComputed, differenceCents: debtComputed - debt.reportedCents },
    cash: { ...cash, computedUnappliedCents: cashComputed, differenceCents: cashComputed - cash.reportedUnappliedCents },
    credit: { ...credit, computedGoodwillCents: creditComputed, differenceCents: creditComputed - credit.reportedGoodwillCents },
    revenue: { ...revenue, differenceCents: revenue.closingCents - reported.closingCents, rollforwardDifferenceCents: revenue.openingCents + revenue.netBillingsCents - revenue.recognizedCents - revenue.closingCents } }
  const coverage = [
    { area: 'Invoice debt, received cash and allocations', state: 'native_sources', detail: 'Issued invoices and received payments dated through this month, using current reductions and allocations.' },
    { area: 'Customer credit movements', state: 'native_sources', detail: 'Current goodwill grants and applications, recorded cash returns and available carried correction credit. Cash application entries are not counted twice.' },
    { area: 'Revenue roll-forward', state: 'native_sources', detail: 'Active native issued schedules and credit contributions with existing closed-period adjustments. Imported and erased sources are excluded.' },
    { area: 'Bad-debt journal synchronization', state: 'limited', detail: 'Only existing bad-debt and recovery journal outcomes. No live ledger balance or credit-note synchronization qualification.' },
    { area: 'Erased customer sources', state: 'excluded', detail: 'Operational sources and cases are withdrawn. Required anonymous financial facts remain in ordinary retained reports and archives.' },
    { area: 'Payouts and processor fees', state: 'limited', detail: `Recorded ${currency} payouts and linked processor transactions in the selected month. Review incomplete itemization and compare paid amounts with the bank statement.` },
    { area: 'Provider tax commitments', state: 'not_covered', detail: 'Native declared tax is not provider commitment proof.' },
    { area: 'Connectors, entities and currencies', state: 'limited', detail: `${currency} native preparation only. Complete connector and entity qualification and other currencies remain required.` },
  ]
  const invoiceLink = (row: Row) => ({ ...row, href: `/api/nectar/invoices/${row.invoice_id}` })
  const sources = {
    invoices: invoices.map((row): Row => ({ ...row, href: `/api/nectar/invoices/${row.id}` })),
    payments: payments.map((row): Row => ({ ...row, href: `/api/nectar/payments/${row.id}/receipt` })),
    allocations: allocations.map(row => ({ ...row, href: `/api/nectar/payments/${row.payment_id}/receipt` })), credits: credits.map(invoiceLink), carried: carried.map(invoiceLink),
    writeOffs: writeOffs.map(invoiceLink), recoveries: recoveries.map(invoiceLink), reversals: reversals.map(invoiceLink),
    movements: movements.map(row => ({ ...row, href: `/api/nectar/customers/${row.customer_id}/balance` })),
    balances: balances.map(row => ({ ...row, href: `/api/nectar/customers/${row.customer}/balance` })),
    revenue: revenueSources.map(({ customerName: _name, entityName: _entity, ...row }) => row), ledger, payouts }
  const basis = await fingerprint({ period, definition: CLOSE_DEFINITION, sources, totals, coverage })
  insist(await closeSequence(env) === seq, 'close_source_changed', 409)
  return { period, currency, definition: CLOSE_DEFINITION, basis, totals, coverage, sources, proofs }
}

export async function scanCloseTieout(env: Bindings, actor: Actor, input: Input) {
  requireCapability(actor, 'read')
  requireCapability(actor, 'propose')
  const period = input.text('period', { max: 7 }), basis = input.text('basis', { max: 64 }), owner = input.text('owner', { max: 100 })
  const seq = await closeSequence(env), packet = await closeTieout(env, actor, period)
  insist(packet.basis === basis, 'close_source_changed', 409)
  try {
    return await saveAssuranceProofs(env, actor, packet.proofs, owner, period, seq, CLOSE_KINDS, 'close.scan')
  } catch (error) {
    // Existing batch guards use a generic refusal for concurrent source changes.
    // Explain that refusal only when the guarded audit sequence actually moved.
    if (error instanceof NectarError && error.code === 'precondition_failed' && await closeSequence(env) !== seq) {
      throw new NectarError('assurance_source_changed', 409)
    }
    throw error
  }
}
