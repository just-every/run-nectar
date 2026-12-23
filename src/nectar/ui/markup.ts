// Page markup made by Nectar's own templates. The private mark cannot be
// carried by a saved or posted record, so those are always printed as text.
export class Html {
  readonly #own = true
  constructor(readonly html: string) {}
  static is(value: unknown): value is Html { return typeof value === 'object' && value !== null && #own in value }
}
