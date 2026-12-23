import type { Row } from './core'
import { micros } from './decimal'

/** Whether a price from this day on stays below a signed minimum. A new plan has no end, so every
 * minimum still open on that day counts, also one that begins later. */
export function belowSignedMinimum(windows: Row[], from: string, unitAmount: string, quantity: number): boolean {
  return windows.some(window => {
    if (window.to <= from) return false
    const months = (Number(window.to.slice(0, 4)) - Number(window.from.slice(0, 4))) * 12 + Number(window.to.slice(5, 7)) - Number(window.from.slice(5, 7))
    return micros(unitAmount) * BigInt(quantity) * BigInt(months) < micros(window.minimum)
  })
}
