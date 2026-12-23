/** The door tools whose saved calls can hold words about people: bank lines about anyone, the buyer of a prepared bill, who
 * paid by card, who owes, who moves in, who said stop, and the addresses and words of a mail that waits for the owner. The other door table, agent_door_standing_approvals, is the
 * owner's lasting yes to a kind of customer mail. It names no customer, so an erasure leaves it, and it travels in archives
 * and exports. */
export const BANK_TOOLS = ['nectar.statement.match', 'nectar.statement.record', 'nectar.payment.move', 'nectar.bills.propose', 'nectar.card_payments.propose', 'nectar.bills.read', 'nectar.invoice.send', 'nectar.reminder.send', 'nectar.move.check', 'nectar.stops.read', 'nectar.stops.take']
const names = BANK_TOOLS.map(name => `'${name}'`).join(',')

/** One customer's erasure clears every saved bank call, approval and review, since
 * each can name several customers. The audit keeps the decision without those words,
 * and the bank-line keys still stop a second recording. */
export const bankCallErasure = [
  `DELETE FROM agent_door_calls WHERE decision_id IN (SELECT id FROM agent_door_audit WHERE json_extract(row,'$.tool') IN (${names}))`,
  `DELETE FROM agent_door_approvals WHERE json_extract(saved,'$.tool') IN (${names})`,
  `DELETE FROM agent_door_reviews WHERE json_extract(saved,'$.tool') IN (${names})`,
]
