// The rehearsal copy as a person leaves it after the guide's step 2: the company, its currency and its tax.
const cookie = await rig.trial.signIn('robin@fernlight.example.com'), api = (path, body, status) => rig.trial.api(path, cookie, body, status)
await api('business.configure', { legal_name: 'Fernlight Software Pty Ltd', address: '1 Example Lane\nSydney NSW 2000', timezone: 'Australia/Sydney', currency: 'AUD', address_country: 'AU', address_region: 'NSW', invoice_prefix: 'PR', payment_terms_days: 14 })
await api('tax.declare', { tax_country: 'AU', tax_mode: 'gst', tax_rate: '10', tax_registration: '51824753556', tax_note: 'GST' })
const [{ id }] = await api('policies'); await api('policy.decide', { request: id, decision: 'approved', confirm_single: true, tax_reviewed: true })
return (await api('business')).taxReady
