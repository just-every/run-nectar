// The owner's switch for customer sign-in at this installation's own address. Other approved addresses stay as they are.
import type { Bindings } from '../../auth.server'
import type { Actor } from '../actor'
import { customerPortal, PORTAL_KEY_MISSING, portalKeyMissing } from '../customer-portal'
import { field, form, h, hidden, tag } from './html'

export async function customerPortalSection(env: Bindings, actor: Actor) {
  const portal = await customerPortal(env), back = '/app/settings#customer-portal'
  const save = (hosts: string[], fields: unknown, submit: string, secondary = false) => form('portal.configure', back, h`${hosts.map(host => hidden('hosts', host))}${portal.parents.map(parent => hidden('parents', parent))}${hidden('brand_color', portal.brandColor)}${fields}`, submit, { secondary })
  const name = field('Name customers see', 'brand_name', { value: portal.brandName, required: false, hint: 'Leave blank to show no name.' }), all = [...portal.others, env.AUTH_ORIGIN]
  return h`<section class="card" aria-labelledby="customer-portal"><div class="card-head"><h2 id="customer-portal">Customer portal</h2>${tag(portal.on ? 'On' : 'Off')}</div>
    <p>Customers sign in with their billing email and an emailed link. They see their bills, what comes next and their payment methods, and can replace the card that automatic charges use.</p>
    ${portalKeyMissing(env) ? h`<p class="banner"><strong>${PORTAL_KEY_MISSING}</strong></p>` : ''}
    ${portal.on ? h`<p>Send customers to <a href="${portal.address}">${portal.address}</a>.</p>` : h`<p>Customers cannot sign in yet, so nobody can replace a card.</p>`}
    ${actor.role === 'owner' ? h`${save(all, name, portal.on ? 'Save portal name' : 'Turn on the customer portal', portal.on)}${portal.on ? save(portal.others, hidden('brand_name', portal.brandName), 'Turn off the customer portal', true) : ''}
      <p class="hint">Any change here signs out customers who are in the portal now.</p>` : h`<p>Only the owner changes this.</p>`}</section>`
}
