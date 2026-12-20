import type { Bindings } from '../../auth.server'
import { ROLE_NAMES, type Actor } from '../actor'
import { billingChoices, linkBilling, operatorChoice, unlinkBilling } from '../agent-door/billing-links'
import type { Input } from '../input'
import { h, hidden, select, table } from './html'

export async function billingLinks(env: Bindings, actor: Actor) {
  const choices = await billingChoices(env, actor)
  if (!choices || (!choices.people.length && !choices.links.length)) return h``
  const { people, links, available, sequence } = choices
  const subjects = people.filter(p => !links.some(l => l.person_id === p.person))
  const operators = available.filter(o => !links.some(l => l.operator_id === o.operator || l.member_id === o.member))
  return h`<section class="card" aria-labelledby="billing-links"><h2 id="billing-links">Delegated billing reads</h2>
    <p>Verify both IDs for the same person before linking. Their agent still needs consent, permission for each read and the required billing role.</p>
    <p><a href="/app/security?returnTo=/app/access">Confirm with your authenticator or passkey</a> within 15 minutes of linking or withdrawing access.</p>
    ${table(['Business person ID', 'Nectar operator', ''], links.map(link => [
      link.person_id, h`${link.name} <code>${link.operator_id}</code>`,
      h`<form method="post" action="/app/access/billing-unlink">${hidden('link', link.id)}<button type="submit" class="secondary">Withdraw link</button></form>`,
    ]), { empty: 'No linked staff.' })}
    ${subjects.length && operators.length ? h`<form method="post" action="/app/access/billing-link" class="columns">
      ${hidden('revision', subjects[0].rev)}${hidden('sequence', sequence)}
      ${select('Business person', 'person', subjects.map(p => ({ value: p.person, label: `${p.name} · ${p.email} · ${p.person}` })), '', { blank: 'Choose a person' })}
      ${select('Nectar operator', 'operator', operators.map(o => ({ value: operatorChoice(o), label: `${o.name} · ${o.email} · ${o.custom_name ?? ROLE_NAMES[o.role]} · ${o.operator}` })), '', { blank: 'Choose an operator' })}
      <button type="submit">Link for billing reads</button>
    </form>` : h`<p>No other eligible pair is available.</p>`}
    <p class="hint">Only active staff who can sign in locally without a required second factor are eligible. Withdraw a link before reassigning it.</p>
  </section>`
}

function save(change: typeof linkBilling) {
  return async (env: Bindings, actor: Actor, input: Input) => {
    await change(env, actor, input)
    return Response.redirect(env.AUTH_ORIGIN + '/app/access#billing-links', 303)
  }
}

export const billingLinkPosts = {
  '/app/access/billing-link': save(linkBilling),
  '/app/access/billing-unlink': save(unlinkBilling),
}
