import assert from 'node:assert/strict'
import { csvRows } from './financial-reports.mjs'
import { applyPolicy } from './policy-helper.mjs'

// USE-006: the live preview shares exact billing inputs, then freezes at issue.
export async function upcomingFlow(h, owner, onReady = async () => {}) {
  const previous = await h.api('business', owner)
  assert.equal(previous.timezone, 'America/Los_Angeles', 'USE-006 fixture uses the declared Pacific business day')
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'flat_rate', tax_rate: '10', tax_note: 'Reviewed upcoming invoice example' })
  await h.api('tax.review', owner, { revision: (await h.api('business', owner)).revision })
  const customer = (await h.api('customer.create', owner, { external_id: 'USE006-LIVE', name: 'Alder Research', billing_email: 'ap@alder.example' })).id
  const other = (await h.api('customer.create', owner, { external_id: 'USE006-OTHER', name: 'Other Research', billing_email: 'ap@other-research.example' })).id
  const meter = (await h.api('meter.create', owner, { code: 'use006-events', name: 'Research events', unit_label: 'events' })).id
  const prices = []
  for (const [code, kind, amount] of [['base', 'flat', '100'], ['seats', 'seat', '20'], ['events', 'unit', '2']]) {
    const product = (await h.api('product.create', owner, { code: `use006-${code}`, name: `Research ${code}` })).id
    prices.push((await h.api('price.create', owner, { product, kind, unit_amount: amount, taxable: true, ...(kind === 'unit' ? { meter } : {}) })).id)
  }
  const subscription = (await h.api('subscription.create', owner, { customer, start_date: '2026-01-01', anchor_day: 1, price: prices, quantity: ['', '2', ''] })).id
  const approved = await h.api('amendment.propose', owner, { subscription, kind: 'fixed_credit', value: '10', effective_from: '2026-01-01', note: 'Launch credit', clause: 'One-time ten dollar launch credit' })
  await h.api('amendment.decide', owner, { amendment: approved.amendment, decision: 'approved' })
  const proposed = await h.api('amendment.propose', owner, { subscription, kind: 'fixed_credit', value: '30', effective_from: '2026-01-01', note: 'Unapproved request', clause: 'Requested credit pending review' })
  const rejected = await h.api('amendment.propose', owner, { subscription, kind: 'fixed_credit', value: '50', effective_from: '2026-01-01', note: 'Declined request', clause: 'Requested credit declined' })
  await h.api('amendment.decide', owner, { amendment: rejected.amendment, decision: 'rejected' })
  await h.api('charge.add', owner, { customer, subscription, amount: '25', description: 'Research onboarding', taxable: true, effective_date: '2026-01-05' })
  const endpoint = `subscriptions/${subscription}/upcoming`
  const january = `${endpoint}?period=2026-01`
  const read = () => h.api(january, owner)
  const submit = (event_id, quantity, occurred_at, target = 'USE006-LIVE') => h.api('usage.submit', owner, { events: [{ event_id, quantity, occurred_at, customer: target, meter: 'use006-events' }] })
  const empty = await read()
  assert.ok(empty.calculation.exceptions.some(row => row.code === 'missing_usage'), 'USE-006 a missing usage feed remains visible for review')
  assert.equal(empty.subscription, subscription)
  assert.equal(empty.customer, customer)
  assert.equal(empty.state, 'preview')
  assert.equal(empty.invoiceId, null)
  assert.deepEqual(empty.period, { start: '2026-01-01', end: '2026-02-01' })
  assert.equal(empty.timezone, previous.timezone)
  assert.ok(Number.isFinite(new Date(empty.generatedAt).getTime()))
  assert.deepEqual([empty.calculation.subtotalCents, empty.calculation.taxCents, empty.calculation.totalCents], [15500, 1550, 17050])
  assert.deepEqual(empty.credits.map(c => c.id), [approved.amendment])
  assert.equal(empty.credits[0].amountCents, 1000)
  assert.equal(empty.credits[0].appliesThisPeriod, true)
  assert.equal(empty.remainingContractCreditCents, 1000)
  // The file a company leaves with says which bill has used a credit, so the next service does not take it off again.
  const exportedCredit = async () => { const row = csvRows(await h.page('/app/exports/subscriptions.csv', owner)).find(row => row.subscription_id === subscription)
    const [credit, ...more] = JSON.parse(row.discounts_json); assert.deepEqual([credit.kind, credit.value, more], ['fixed_credit', '10.00', []]); return credit.used_on_invoice }
  assert.equal(await exportedCredit(), undefined)
  assert.ok(!empty.calculation.inputs.amendments.some(a => [proposed.amendment, rejected.amendment].includes(a.id)))

  const emptyHtml = await h.page(`/app/subscriptions/${subscription}?preview_period=2026-01`, owner)
  assert.ok(emptyHtml.includes('$170.50') && emptyHtml.includes('$10.00'), 'USE-006 operator preview shows the same pending credit and total')
  const billDay = new Date(empty.billingDueDate).toLocaleDateString('en-US', { timeZone: 'UTC', dateStyle: 'medium' })
  assert.ok(emptyHtml.includes(billDay), 'USE-006 the preview includes the calculated bill date')

  const event = ['use006-a', '3.25', '2026-01-05T12:00:00-08:00']
  assert.equal((await submit(...event)).accepted, 1)
  const first = await read()
  assert.equal(Number(first.meters[0].quantity), 3.25)
  assert.deepEqual([first.calculation.subtotalCents, first.calculation.taxCents, first.calculation.totalCents], [16150, 1615, 17765])
  assert.notEqual(first.calculation.fingerprint, empty.calculation.fingerprint)
  assert.equal((await submit(...event)).duplicates, 1)
  assert.deepEqual((await read()).calculation, first.calculation, 'USE-006 replay does not change the calculation')
  await submit('use006-foreign', '900', '2026-01-05T12:00:00-08:00', 'USE006-OTHER')
  assert.deepEqual((await read()).calculation, first.calculation, 'USE-006 another customer cannot affect this preview')
  await submit('use006-b', '1.25', '2026-01-05T13:00:00-08:00')
  const second = await read()
  assert.equal(Number(second.meters[0].quantity), 4.5)
  assert.equal(second.meters[0].events, 2)
  assert.deepEqual([second.calculation.subtotalCents, second.calculation.taxCents, second.calculation.totalCents], [16400, 1640, 18040])
  const control = { customer, meter: 'use006-events', day: '2026-01-05', expected_count: 2, expected_quantity: '4.5' }
  await h.api('usage.control', owner, control)
  const matched = await read()
  assert.ok(!matched.calculation.exceptions.some(e => e.code === 'usage_reconciliation'))
  assert.notEqual(matched.calculation.fingerprint, second.calculation.fingerprint)
  await h.api('usage.control', owner, { ...control, expected_count: 3, expected_quantity: '5' })
  const mismatch = await read()
  assert.ok(mismatch.calculation.exceptions.some(e => e.code === 'usage_reconciliation'))
  assert.notEqual(mismatch.calculation.fingerprint, matched.calculation.fingerprint)
  await h.api('usage.control', owner, control)
  await submit('use006-start', '0.5', '2026-01-01T08:00:00Z')
  await submit('use006-end', '0.5', '2026-02-01T07:59:59Z')
  await submit('use006-next-period', '9', '2026-02-01T08:00:00Z')
  const final = await read()
  assert.equal(Number(final.meters[0].quantity), 5.5)
  assert.deepEqual([...final.meters[0].eventIds].sort(), ['use006-a', 'use006-b', 'use006-start', 'use006-end'].sort())
  assert.equal(Number(final.meters[0].lateQuantity), 0)
  assert.deepEqual([final.calculation.subtotalCents, final.calculation.taxCents, final.calculation.totalCents], [16600, 1660, 18260])
  const run = await h.api('billrun.prepare', owner, { period: '2026-01' })
  const invoiceId = (await h.api(`runs/${run.id}`, owner)).invoices.find(i => i.customer_id === customer).id
  const invoice = await h.api(`invoices/${invoiceId}`, owner)
  assert.deepEqual(final.calculation.inputs, invoice.calculation.inputs)
  assert.equal(final.calculation.fingerprint, invoice.source_fingerprint)
  assert.equal(final.calculation.version, invoice.calc_version)
  assert.deepEqual([final.calculation.subtotalCents, final.calculation.taxCents, final.calculation.totalCents], [invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents])
  assert.deepEqual(final.calculation.lines, invoice.lines.map(line => ({ kind: line.kind, description: line.description, quantity: line.quantity, unitAmount: line.unit_amount, amountCents: line.amount_cents, taxable: !!line.taxable, priceId: line.price_id, meterId: line.meter_id, periodStart: line.period_start, periodEnd: line.period_end, evidence: line.evidence })))
  await h.api('invoice.approve', owner, { invoice: invoiceId, acknowledge: true })
  await h.api('invoice.finalise', owner, { invoice: invoiceId, issue_date: '2026-02-01' })
  const issued = await read()
  assert.equal(issued.state, 'issued')
  assert.equal(issued.invoiceId, invoiceId)
  assert.deepEqual(issued.calculation, final.calculation)
  assert.equal(issued.remainingContractCreditCents, 0)
  assert.deepEqual(issued.credits, [])
  assert.equal(await exportedCredit(), (await h.api(`invoices/${invoiceId}`, owner)).number)
  await submit('use006-late-january', '1.75', '2026-01-15T12:00:00-08:00')
  assert.deepEqual((await read()).calculation, issued.calculation, 'USE-006 issued inputs remain frozen after late ingestion')
  const february = await h.api(`${endpoint}?period=2026-02`, owner)
  assert.equal(Number(february.meters[0].quantity), 9)
  assert.equal(Number(february.meters[0].lateQuantity), 1.75)
  assert.deepEqual(february.meters[0].lateEventIds, ['use006-late-january'])
  assert.equal(february.remainingContractCreditCents, 0)
  assert.ok(february.calculation.exceptions.some(e=>e.code==='historical_usage_correction'),'USE-004 late native usage remains visible but cannot issue as a fresh aggregate against an issued period')

  const current = await h.api(endpoint, owner)
  const localParts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: previous.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).filter(p => p.type !== 'literal').map(p => [p.type, p.value]))
  const localDay = `${localParts.year}-${localParts.month}-${localParts.day}`
  assert.equal(current.period.start, `${localDay.slice(0, 7)}-01`)
  const nextMonth = new Date(`${current.period.start}T12:00:00Z`)
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
  assert.equal(current.period.end, nextMonth.toISOString().slice(0, 10))
  await submit('use006-current', '0.75', `${current.period.start}T12:00:00-08:00`)
  const streamed = await h.api(endpoint, owner)
  assert.equal(Number(streamed.meters[0].quantity), Number(current.meters[0].quantity) + 0.75)
  assert.ok(streamed.meters[0].eventIds.includes('use006-current'))
  assert.notEqual(streamed.calculation.fingerprint, current.calculation.fingerprint)
  assert.deepEqual([streamed.calculation.subtotalCents,streamed.calculation.taxCents,streamed.calculation.totalCents],[16300,1630,17930])
  const liveHtml = await h.page(`/app/subscriptions/${subscription}`, owner)
  assert.ok(liveHtml.includes('0.75 events') && liveHtml.includes('$179.30'), 'USE-006 operator refresh immediately agrees with the live API')
  await h.api(`${endpoint}?period=2025-12`, owner, undefined, 409)
  assert.ok((await h.page(`/app/subscriptions/${subscription}?preview_period=2025-12`, owner)).includes('id="upcoming"'), 'USE-006 an inactive selected period preserves the subscription page')

  const anchoredSubscription = (await h.api('subscription.create', owner, { customer: other, start_date: '2026-01-15', anchor_day: 15, price: [prices[0]] })).id
  const anchored = await h.api(`subscriptions/${anchoredSubscription}/upcoming`, owner)
  const expectedAnchor = new Date(`${localDay.slice(0, 7)}-15T12:00:00Z`)
  if (Number(localParts.day) < 15) expectedAnchor.setUTCMonth(expectedAnchor.getUTCMonth() - 1)
  assert.equal(anchored.period.start, expectedAnchor.toISOString().slice(0, 10), 'USE-006 default uses the subscription anchor in the business timezone')
  expectedAnchor.setUTCMonth(expectedAnchor.getUTCMonth() + 1)
  assert.equal(anchored.period.end, expectedAnchor.toISOString().slice(0, 10))
  assert.deepEqual((await h.api(`subscriptions/${anchoredSubscription}/upcoming?period=2026-01`, owner)).period, { start: '2026-01-15', end: '2026-02-15' })

  await h.api('access.give', owner, { email: 'upcoming-accountant@example.test', name: 'Upcoming Accountant', role: 'accountant' })
  const accountant = await h.signIn('upcoming-accountant@example.test', { requested: true })
  const prepareKey = await h.api('credential.issue', owner, { name: 'Upcoming preparation', scopes: ['prepare'] })
  const usageKey = await h.api('credential.issue', owner, { name: 'Upcoming ingestion', scopes: ['usage'] })
  for (const who of [accountant, { bearer: prepareKey.key }])
    assert.deepEqual((await h.api(january, who)).calculation, issued.calculation)
  await h.api(january, { bearer: usageKey.key }, undefined, 403)
  await h.api(january, undefined, undefined, 401)
  await h.api('subscriptions/missing/upcoming?period=2026-01', owner, undefined, 404)
  for (const period of ['2026-13', '2026-00', '2026-1', 'nonsense'])
    await h.api(`${endpoint}?period=${period}`, owner, undefined, 400)
  const path = `/app/subscriptions/${subscription}?preview_period=2026-01`
  const html = await h.page(path, accountant)
  assert.match(html, /id="upcoming"/)
  assert.match(html, /182\.60/)
  const usageHtml = await h.page('/app/usage?period=2026-01', owner)
  assert.ok(usageHtml.includes(`/app/subscriptions/${subscription}`) && usageHtml.includes('#upcoming'))
  // CUS-001 composes these same calculations on the customer record. No
  // separate pricing model or customer-level estimate is allowed to drift.
  const extra = (await h.api('subscription.create', owner, { customer, start_date: '2026-01-15', anchor_day: 15, price: [prices[0]] })).id
  const future = (await h.api('subscription.create', owner, { customer, start_date: '2099-01-01', anchor_day: 1, price: [prices[0]] })).id
  const customerPath = `customers/${customer}?preview_period=2026-01`
  const customerRows = () => h.api(customerPath, owner).then(record => record.upcoming)
  const rows = await customerRows()
  assert.deepEqual(new Set(rows.map(row => row.subscription)), new Set([subscription, extra, future]), 'CUS-001 every own subscription appears, including one outside the selected period')
  const frozen = rows.find(row => row.subscription === subscription), fresh = rows.find(row => row.subscription === extra)
  assert.deepEqual([frozen.state, frozen.invoiceId, frozen.subtotalCents, frozen.taxCents, frozen.totalCents], ['issued', invoiceId, 16600, 1660, 18260])
  assert.deepEqual([fresh.state, fresh.subtotalCents, fresh.taxCents, fresh.totalCents], ['preview', 10000, 1000, 11000])
  assert.deepEqual(fresh.period, { start: '2026-01-15', end: '2026-02-15' }, 'CUS-001 each row keeps its own anchor')
  const unavailable = rows.find(row => row.subscription === future)
  assert.equal(unavailable.reason, 'subscription_not_in_period')
  assert.equal(unavailable.totalCents, null, 'CUS-001 no charge is invented outside service dates')
  assert.ok(!rows.some(row => row.subscription === anchoredSubscription), 'CUS-001 another customer’s subscription never appears')
  for (const row of [frozen, fresh]) {
    const direct = await h.api(`subscriptions/${row.subscription}/upcoming?period=2026-01`, owner)
    assert.equal(row.totalCents, direct.calculation.totalCents)
    assert.equal(row.sourcePath, `/app/subscriptions/${row.subscription}?preview_period=2026-01#upcoming`)
  }
  const februaryCustomer = await h.api(`customers/${customer}?preview_period=2026-02`, owner)
  const liveBefore = februaryCustomer.upcoming.find(row => row.subscription === subscription)
  await submit('cus001-live-change', '1', '2026-02-15T12:00:00-08:00')
  const liveAfter = (await h.api(`customers/${customer}?preview_period=2026-02`, owner)).upcoming.find(row => row.subscription === subscription)
  assert.equal(liveAfter.totalCents - liveBefore.totalCents, 220, 'CUS-001 refreshing uses new usage with exact tax')
  assert.deepEqual((await customerRows()).find(row => row.subscription === subscription), frozen, 'CUS-001 later usage never rewrites the issued row')
  await h.api('usage.control', owner, { customer, meter: 'use006-events', day: '2026-02-15', expected_count: 2, expected_quantity: '2' })
  assert.ok((await h.api(`customers/${customer}?preview_period=2026-02`, owner)).upcoming.find(row => row.subscription === subscription).exceptions.some(row => row.code === 'usage_reconciliation'), 'CUS-001 a source-control mismatch stays visible for review')
  assert.deepEqual((await h.api(`customers/${other}?preview_period=2025-12`, owner)).upcoming.map(row => row.reason), ['subscription_not_in_period'])
  assert.deepEqual((await h.api(`customers/${other}?preview_period=2026-01`, owner)).upcoming.map(row => row.totalCents), [11000])
  assert.equal((await h.api(`customers/${customer}?preview_period=`, owner)).upcoming.find(row => row.subscription === subscription).period.start, current.period.start, 'CUS-001 an empty month selects the current anchor period')
  await h.api(`customers/${customer}?preview_period=2026-13`, owner, undefined, 400)
  for (const [role, visible] of [['support', true], ['collections', false], ['sales', false]]) {
    const email = `cus001-preview-${role}@example.test`
    await h.api('access.give', owner, { email, name: `Preview ${role}`, role })
    const who = await h.signIn(email, { requested: true })
    const record = await h.api(customerPath, who)
    assert.deepEqual(record.upcoming, visible ? rows : null, 'CUS-001 composition retains subscription and invoice family checks')
    const page = await h.page(`/app/${customerPath}`, who)
    assert.equal(page.includes('id="customer-upcoming"'), visible)
  }
  for (const who of [accountant, { bearer: prepareKey.key }]) assert.deepEqual((await h.api(customerPath, who)).upcoming, rows)
  await h.api(customerPath, undefined, undefined, 401)
  const beforeRead = { audit: await h.api('audit', owner), runs: await h.api('runs', owner), invoices: await h.api('invoices', owner) }
  const customerHtml = await h.page(`/app/${customerPath}`, owner)
  assert.ok(customerHtml.includes('$182.60') && customerHtml.includes('$110.00') && customerHtml.includes('Outside service dates.'), 'CUS-001 the customer screen renders independently calculated totals and unavailable states')
  assert.ok(customerHtml.includes(frozen.sourcePath.replaceAll('&', '&amp;')) && customerHtml.includes(fresh.sourcePath.replaceAll('&', '&amp;')), 'CUS-001 each figure opens its original calculation')
  await customerRows()
  assert.deepEqual({ audit: await h.api('audit', owner), runs: await h.api('runs', owner), invoices: await h.api('invoices', owner) }, beforeRead, 'CUS-001 preview reads prepare, approve and issue nothing')
  const between = (await h.api('customer.create', owner, { external_id: 'USE006-QUARTER', name: 'Quarterly Research', billing_email: 'ap@quarterly-research.example' })).id
  const retainer = (await h.api('product.create', owner, { code: 'use006-retainer', name: 'Research retainer' })).id
  const quarterly = (await h.api('price.create', owner, { product: retainer, kind: 'flat', unit_amount: '300', taxable: true, billing_interval: 'quarter', billing_timing: 'advance' })).id
  await h.api('subscription.create', owner, { customer: between, start_date: '2026-01-01', anchor_day: 1, price: [quarterly] })
  const [quiet] = (await h.api(`customers/${between}?preview_period=2026-02`, owner)).upcoming
  assert.deepEqual([quiet.reason, quiet.totalCents, quiet.invoiceId], ['billing_window_not_due', null, null])
  assert.ok((await h.page(`/app/customers/${between}?preview_period=2026-02`, owner)).includes(quiet.sourcePath), 'The month without a bill links to its subscription preview')
  await prepaidUpcomingBalances(h, owner, current.period.start.slice(0, 7), localDay)
  await onReady({ h, owner, customer, other, subscription, extra, future, customerPath, rows })
  console.log('CUS-001 customer upcoming composition, exact totals, current usage, issued custody, anchors and authority passed')
  await h.api('credential.revoke', owner, { key: prepareKey.id })
  await h.api('credential.revoke', owner, { key: usageKey.id })
  await applyPolicy(h, owner, 'tax.declare', { tax_jurisdiction: previous.tax_jurisdiction, tax_mode: previous.tax_mode, tax_rate: previous.tax_rate, tax_note: previous.tax_note })
  await h.api('tax.review', owner, { revision: (await h.api('business', owner)).revision })
  console.log('USE-006 live usage, exact upcoming calculation, contract credits, timezone boundaries and frozen issued preview passed')
  return { subscription, customer, invoiceId, paths: [path, `/app/subscriptions/${subscription}`, '/app/usage?period=2026-01'] }
}

// Current prepaid balances are an independently dated ledger projection, even
// beside a historical issued invoice. Every lot comes from governed public doors.
async function prepaidUpcomingBalances(h, owner, month, asOf) {
  const api=(path,body,status)=>h.api(path,owner,body,status)
  const priorDate=new Date(`${month}-01T12:00:00Z`);priorDate.setUTCMonth(priorDate.getUTCMonth()-1)
  const prior=priorDate.toISOString().slice(0,7),from=`${prior}-01`
  const customer=(await api('customer.create',{external_id:'synthetic-upcoming-prepaid',name:'Upcoming prepaid research',billing_email:'prepaid-upcoming@example.test'})).id
  const meters=[],prices=[]
  for(const suffix of ['units','money']){
    const meter=(await api('meter.create',{code:`upcoming-prepaid-${suffix}`,name:`Upcoming ${suffix}`,unit_label:'events'})).id
    const product=(await api('product.create',{code:`upcoming-prepaid-${suffix}`,name:`Upcoming ${suffix}`})).id
    meters.push(meter);prices.push((await api('price.create',{product,kind:'unit',meter,unit_amount:'2',taxable:true})).id)
  }
  const subscription=(await api('subscription.create',{customer,start_date:from,price:prices})).id
  await api('access.give',{email:'upcoming-prepaid-finance@example.test',name:'Prepaid finance',role:'finance'})
  const finance=await h.signIn('upcoming-prepaid-finance@example.test',{requested:true})
  const grant=async(terms,fund=true)=>{
    const request=await api('prepaid.prepare',{subscription,mode:'grant',kind:'money',source:'promotion',amount:'5',effective_date:from,expires_date:'2099-01-01',priority:0,expiry_consent:true,...terms})
    const approved=await h.api('prepaid.decide',finance,{request:request.request,decision:'approved'})
    if(terms.source==='purchase'&&fund){
      const purchase=await api('prepaid.purchase.prepare',{intent:approved.fundingIntent,issue_date:from})
      await api('invoice.approve',{invoice:purchase.invoice,acknowledge:true})
      await api('invoice.finalise',{invoice:purchase.invoice,issue_date:from})
      const invoice=await api(`invoices/${purchase.invoice}`)
      const payment=await api('payment.record',{customer,amount:(invoice.total_cents/100).toFixed(2),received_on:from,method:'bank_transfer',reference:`synthetic-upcoming-${request.request}`})
      await api('payment.allocate',{payment:payment.payment,invoice:invoice.id,amount:(invoice.total_cents/100).toFixed(2)})
      await api('prepaid.funding.confirm',{intent:approved.fundingIntent,confirm:true})
    }
    return request
  }
  await grant({source:'purchase',amount:'100',meter:meters[1],priority:10})
  await grant({amount:'5',meter:meters[1]})
  await grant({kind:'units',source:'purchase',amount:'3',purchase_amount:'3',meter:meters[0],priority:10})
  await grant({kind:'units',amount:'1',meter:meters[0]})
  await grant({kind:'units',amount:'2',meter:meters[0],priority:100})
  await api('usage.submit',{events:[{event_id:'synthetic-upcoming-units',customer:'synthetic-upcoming-prepaid',meter:'upcoming-prepaid-units',quantity:'2',occurred_at:`${prior}-15T12:00:00Z`},
    {event_id:'synthetic-upcoming-money',customer:'synthetic-upcoming-prepaid',meter:'upcoming-prepaid-money',quantity:'4',occurred_at:`${prior}-15T12:00:00Z`}]})
  const run=await api('billrun.prepare',{period:prior}),invoices=(await api(`runs/${run.id}`)).invoices.filter(row=>row.customer_id===customer)
  assert.equal(invoices.length,1)
  await api('invoice.approve',{invoice:invoices[0].id,acknowledge:true})
  await api('invoice.finalise',{invoice:invoices[0].id,issue_date:`${month}-01`})
  // A subsequently approved expired lot is held unavailable until an explicit
  // settlement. Future and merely approved unpaid purchases are not funds.
  await grant({amount:'2',meter:meters[1],expires_date:`${month}-01`,priority:1000})
  await grant({amount:'11',meter:meters[1],effective_date:'2098-01-01'})
  await grant({source:'purchase',amount:'30',meter:meters[1]},false)
  const ledger=await api(`prepaid/${subscription}`),before={ledger,audit:await api('audit'),runs:await api('runs'),invoices:await api('invoices')}
  const preview=await api(`subscriptions/${subscription}/upcoming?period=${prior}`)
  assert.equal(preview.state,'issued')
  assert.equal(preview.prepaid.asOf,asOf,'A historical issued calculation displays current prepaid balances')
  const money=preview.prepaid.balances.find(row=>row.kind==='money'&&row.meterId===meters[1])
  assert.deepEqual([money.remainingN,money.availableN,money.liabilityCents,money.purchasedRemainingN,money.promotionalRemainingN],[9900,9700,9700,9700,200])
  const units=preview.prepaid.balances.find(row=>row.kind==='units'&&row.meterId===meters[0])
  assert.deepEqual([units.remainingN,units.availableN,units.liabilityCents,units.purchasedRemainingN,units.promotionalRemainingN],[4000000,4000000,200,2000000,2000000])
  const customerView=await api(`customers/${customer}?preview_period=${prior}`)
  assert.deepEqual(customerView.upcoming[0].prepaid,preview.prepaid,'Customer composition carries the same typed current balance')
  const html=await h.page(`/app/subscriptions/${subscription}?preview_period=${prior}`,owner)
  assert.ok(html.includes('$99.00')&&html.includes('$97.00')&&html.includes(`/app/prepaid/${subscription}`),'Upcoming card renders actual recorded and available money with a financial source link')
  const sales=await h.signIn('cus001-preview-sales@example.test')
  const salesView=await h.api(`subscriptions/${subscription}/upcoming?period=${month}`,sales)
  assert.deepEqual(salesView.prepaid,preview.prepaid,'Subscription readers can see balances without invoice-read authority')
  await h.api(`prepaid/${subscription}`,sales,undefined,403)
  const salesHtml=await h.page(`/app/subscriptions/${subscription}?preview_period=${month}`,sales)
  assert.ok(salesHtml.includes('$97.00')&&!salesHtml.includes(`href="/app/prepaid/${subscription}"`),'Sales sees balances without a forbidden invoice-ledger source link')
  assert.deepEqual({ledger:await api(`prepaid/${subscription}`),audit:await api('audit'),runs:await api('runs'),invoices:await api('invoices')},before,'Upcoming and customer reads never spend, expire, fund or settle prepaid balances')
}
