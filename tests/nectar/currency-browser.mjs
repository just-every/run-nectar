// CAT-008: native source, rate-entry and collection forms over the asserted Worker flow.
import assert from 'node:assert/strict'
import {mkdir,writeFile} from 'node:fs/promises'
import {chromium} from '@playwright/test'
import {harness} from './harness.mjs'
import {currencyFlow,harnessOptions} from './currency.mjs'
import {irishSetup} from './regional-ie.mjs'
import {oneCurrencyMonth} from './one-currency-month.mjs'
// --regional-setup: a fresh Australian installation, then a fresh Irish one (regional-ie.mjs), each from an empty business.
const regional = process.argv.includes('--regional-setup')
const directory=process.env.NECTAR_EVIDENCE_DIR??(regional ? '.evidence/regional-setup' : '.evidence/currency')
await mkdir(directory,{recursive:true})
if (regional) { await run('au'); await run('ie') } else await run('currency')

async function run(flow) {
const ireland = flow === 'ie'
const h=await harness({assets:true,...harnessOptions()}),captures=[]
let browser
try{
  await h.raw('/auth/bootstrap',{body:{token:h.vars.SETUP_TOKEN,displayName:'Nectar Owner'}})
  const owner=await h.signIn(h.vars.OWNER_EMAIL)
  await h.raw('/setup',{cookie:owner,form:new URLSearchParams({confirm:'yes'})})
  if (!regional) await h.api('business.configure',owner,{legal_name:'Alder Research Software',timezone:'UTC',invoice_prefix:'ALDER',payment_terms_days:30})
  browser=await chromium.launch({headless:true,args:['--use-mock-keychain','--password-store=basic']})
  const context=await browser.newContext(),page=await context.newPage()
  await context.addCookies(owner.split('; ').map(value=>{const i=value.indexOf('=');return {name:value.slice(0,i),value:value.slice(i+1),url:h.origin}}))
  const both=async(label,path)=>{
    assert.equal((await page.goto(h.origin+path)).status(),200)
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:950})
      assert.equal(await page.locator('main h1').count(),1)
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`${label} fits ${width}`)
      const iconOnly=await page.locator('a,button,[role=button]').evaluateAll(nodes=>nodes.filter(n=>!n.textContent.trim()&&n.querySelector('svg,img')).map(n=>n.outerHTML));assert.deepEqual(iconOnly,[])
      const file=`${width}-${label}.png`;await page.screenshot({path:`${directory}/${file}`,fullPage:true});captures.push({width,label,file});console.log('BROWSER',width,label)
    }
  }
  const submit=async(form)=>{await Promise.all([page.waitForNavigation({waitUntil:'load'}),form.locator('button[type="submit"]').click()]);assert.equal(new URL(page.url()).searchParams.get('error'),null)}
  if (ireland) await irishSetup(h, owner, page, both, submit)
  else if (regional) await regionalSetup(h, owner, page, both, submit)
  else await currencyFlow(h,owner,{
    recordRate:async(payload)=>{
      await page.goto(h.origin+'/app/reports/currency?from=2026-10-01&to=2026-10-23')
      const form=page.locator('form[action="/app/do/currency.rate.record"]')
      await form.locator('[name=currency]').selectOption(payload.currency)
      for(const key of ['rate_date','usd_per_unit','source'])await form.locator(`[name=${key}]`).fill(payload[key])
      await submit(form)
    },
    confirmCollection:async({invoice,prepared})=>{
      await page.goto(h.origin+`/app/invoices/${invoice}`)
      const form=page.locator('form[action="/app/do/collection.confirm"]');assert.equal(await form.locator('[name=request]').inputValue(),prepared.id)
      await form.locator('[name=confirm]').check();await submit(form)
      return (await h.api('native-collections',owner)).find(r=>r.id===prepared.id)
    },
    onState:async({stage,customer,invoice,run,aggregates})=>{
      if(stage==='aggregate'){
        for(const metric of ['billings','collections','credits','tax']){
          await both(`cad-${metric}-usd-report`,`/app/reports/${metric}?period=2026-10&customer=${customer}`)
          const entry=aggregates.reports[metric].entries.find(row=>row.nativeCurrency==='CAD')
          assert.ok(entry)
          await both(`cad-${metric}-usd-source`,entry.href)
        }
      }else if(stage==='missing-rate'){
        await both('cad-overdue-work','/app')
        await both('cad-catalog-books','/app/catalog')
        await both('cad-missing-daily-rate','/app/reports/currency?from=2026-10-01&to=2026-10-23')
        await both('cad-bill-run',`/app/billing/${run}`)
      }else if(stage==='review')await both('cad-exact-card-review',`/app/invoices/${invoice}`)
      else{
        await both('cad-collected-invoice',`/app/invoices/${invoice}`)
        await both('cad-customer-record',`/app/customers/${customer}`)
        await both('cad-usd-sourced-report','/app/reports/currency?from=2026-10-01&to=2026-10-23')
        await h.api('portal.configure',owner,{hosts:[h.origin],parents:[]})
        const session=await h.api('portal.session.issue',owner,{customer,origin:h.origin,audience:'hosted'})
        const path=`/portal/invoices/${invoice}?session=${encodeURIComponent(session.token)}`
        await both('cad-customer-invoice',path)
        assert.ok((await page.locator('main').textContent()).includes('CAD'))
      }
    },
  })
  await writeFile(`${directory}/${ireland ? 'screens-ie' : 'screens'}.json`,JSON.stringify({journey:ireland?'Irish setup: EUR, reviewed VAT, reverse charge and payment':regional?'Regional setup and first invoice':'CAT-008 current currency doors',captures},null,2))
}finally{await browser?.close();await h.close()}
}

async function regionalSetup(h, owner, page, capture, submit) {
  const form = action => page.locator(`form[action="/app/do/${action}"]`)
  const control = (action, name) => form(action).locator(`[name="${name}"]`)
  const api = (action, body, status) => h.api(action, owner, body, status)
  const go = path => page.goto(h.origin + path)

  await capture('au-first-run', '/app/settings')
  const identity = 'business.configure'
  for (const name of ['address_country', 'currency', 'timezone']) {
    assert.equal(await control(identity, name).inputValue(), '')
  }
  const proposed = { legal_name: 'Synthetic Ashgrove Studio', address_country: 'AU', timezone: 'Australia/Brisbane', invoice_prefix: 'AU', payment_terms_days: 30 }
  assert.equal((await api(identity, proposed, 400)).error, 'address_region_required')
  assert.equal((await api(identity, { ...proposed, address_region: 'QLD' }, 400)).error, 'workspace_currency_required')
  await control(identity, 'legal_name').fill(proposed.legal_name)
  await control(identity, 'address').fill('1 Example St, Ashgrove 4060')
  await control(identity, 'address_country').selectOption('AU')
  await control(identity, 'address_region').fill('QLD')
  await control(identity, 'currency').selectOption('AUD')
  await control(identity, 'timezone').selectOption('Australia/Brisbane')
  await submit(form(identity))
  await capture('au-billing-identity-saved', '/app/settings')
  const saved = await api('business')
  assert.deepEqual([saved.address_country, saved.address_region, saved.currency, saved.timezone], ['AU', 'QLD', 'AUD', 'Australia/Brisbane'])
  assert.equal(saved.taxReady, false)
  assert.equal(await control('tax.declare', 'tax_country').inputValue(), '')
  assert.equal(await control('tax.declare', 'tax_jurisdiction').inputValue(), '')
  assert.equal(await control('tax.declare', 'tax_mode').inputValue(), '')
  await api('tax.declare', { tax_jurisdiction: 'CA', tax_mode: 'gst', tax_rate: '10', tax_note: 'Synthetic example' }, 400)

  const tax = 'tax.declare'
  await control(tax, 'tax_country').selectOption('AU')
  await control(tax, 'tax_mode').selectOption('gst')
  await control(tax, 'tax_rate').fill('10')
  await control(tax, 'tax_note').fill('Synthetic tax-exclusive rate for this test business')
  await submit(form(tax))
  await capture('au-pending-gst', '/app/settings')
  const confirmation = form('policy.decide').filter({ has: page.locator('input[value="approved"]') })
  await confirmation.locator('[name=confirm_single]').check()
  await submit(confirmation)
  assert.equal((await api('business')).taxReady, false)

  const product = (await api('product.create', { code: 'ashgrove-services', name: 'Synthetic services' })).id
  const price = (await api('price.create', { product, kind: 'flat', unit_amount: '125' })).id
  assert.equal((await api('catalog')).prices.find(row => row.id === price).currency, 'AUD')
  await capture('au-catalog', '/app/catalog')
  for (const currency of await control('price.create', 'currency').all()) assert.equal(await currency.inputValue(), 'AUD')
  await capture('au-customers', '/app/customers')
  const customerForm = 'customer.create'
  assert.equal(await control(customerForm, 'currency').inputValue(), 'AUD')
  await control(customerForm, 'external_id').fill('TEST-AU-1')
  await control(customerForm, 'name').fill('Synthetic Brisbane customer')
  await control(customerForm, 'billing_email').fill('brisbane@example.test')
  await submit(form(customerForm))
  const customer = new URL(page.url()).pathname.split('/').at(-1)

  const serviceDate = '2026-10-22'
  const taxable = await api('charge.add', { customer, price, effective_date: serviceDate })
  await api('charge.add', { customer, amount: '25', description: 'Synthetic non-taxable fee', taxable: false, effective_date: serviceDate })
  await capture('au-customer-record', `/app/customers/${customer}`)
  const manual = form('invoice.manual')
  assert.equal(await manual.locator(`[value="${taxable.charge}"]`).count(), 1)
  for (const charge of await manual.locator('[name=charges]').all()) await charge.check()
  await control('invoice.manual', 'service_date').fill(serviceDate)
  await submit(manual)
  const invoicePath = new URL(page.url()).pathname
  const invoiceId = invoicePath.split('/').at(-1)
  await submit(form('invoice.approve'))
  const beforeReview = await api('invoice.finalise', { invoice: invoiceId, issue_date: serviceDate }, 409)
  assert.equal(beforeReview.error, 'tax_not_reviewed')
  await go('/app/settings')
  await submit(form('tax.review'))
  assert.equal((await api('business')).taxReady, true)
  await capture('au-reviewed-gst', '/app/settings')
  await go(invoicePath)
  await control('invoice.finalise', 'issue_date').fill(serviceDate)
  await submit(form('invoice.finalise'))
  const invoice = await api(invoicePath.slice('/app/'.length))
  assert.deepEqual([invoice.status, invoice.currency, invoice.subtotal_cents, invoice.tax_cents, invoice.total_cents], ['issued', 'AUD', 15000, 1250, 16250])
  assert.equal(invoice.calculation.tax.jurisdiction, 'AU')
  assert.equal(invoice.calculation.tax.taxableBaseCents, 12500)
  const issuer = JSON.parse(invoice.billing_route_json)
  assert.deepEqual([issuer.addressCountry, issuer.addressRegion], ['AU', 'QLD'])
  await capture('au-issued-invoice', invoicePath)
  assert.equal(await form('collection.ap.rejection.record').count(), 0)
  const ap = await api('contact.add', { customer, name: 'Synthetic AP', email: 'ap@example.test' })
  const rejection = await api('collection.ap.rejection.record', { invoice: invoiceId, contact: ap.contact, reference: 'AU-AP-1' }, 409)
  assert.equal(rejection.error, 'nothing_overdue')
  // The company's invoice list reads its AUD invoices without any US setup or USD rate.
  assert.equal((await go('/app/receivables')).status(), 200)
  assert.match(await page.locator('[aria-label="Invoices"]').innerText(), /AUD 162\.50/)
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `receivables fits ${width}`)
    await page.screenshot({ path: `${directory}/${width}-au-receivables.png`, fullPage: true })
  }
  await go(invoicePath)

  await control('credit.issue', 'amount').fill('16.25')
  await control('credit.issue', 'reason').fill('Synthetic short delivery')
  await submit(form('credit.issue'))
  const [credit] = (await api(invoicePath.slice('/app/'.length))).credits
  assert.deepEqual([credit.amount_cents, credit.subtotal_cents, credit.tax_cents], [1625, 1500, 125])
  const payment = 'payment.record'
  await control(payment, 'amount').fill('140.00')
  await control(payment, 'received_on').fill(serviceDate)
  await control(payment, 'reference').fill('SYNTHETIC-AU-PAYMENT')
  await submit(form(payment))
  await control('payment.allocate', 'amount').fill('140.00')
  await submit(form('payment.allocate'))
  const paid = await api(invoicePath.slice('/app/'.length))
  assert.equal(paid.balanceCents, 625)
  assert.equal((await api(`customers/${customer}`)).ledger.payments[0].currency, 'AUD')

  const reportPath = `/app/reports/currency?from=${serviceDate}&to=${serviceDate}`
  // One currency needs no US dollar rate.
  const report = await api(reportPath.slice('/app/'.length))
  assert.deepEqual(report.totals, { invoice: 16250, payment: 14000, credit: 0 })
  await capture('au-currency-report', reportPath)
  await oneCurrencyMonth(h, owner, { currency: 'AUD', month: '2026-10', today: '2026-11-24T10:00:00Z', late: customer,
    ledger: { reports: { billings: 16250, tax: 1125, credits: 1625, collections: 14000 }, beforeTaxCents: 13500, owedCents: 625 } })
}
