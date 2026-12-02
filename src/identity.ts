// This edition's identity: what its installed Lobby and its run site say.
// The deployment name and colour are the ones setup saves in src/branding.json; replace
// the purpose and tagline with the product's own when it has one.
import type { EditionIdentity } from './base/identity'
import branding from './branding.json'
import site from '../deploy-site.json'
import seed from '../seed.json'

export const identity: EditionIdentity = {
  // The seed's own name (seed.json), credited in the Lobby footer; `deployment` is the name setup saves.
  product: seed.name,
  deployment: branding.name,
  purpose: '{deployment} turns your subscriptions and usage into invoices that show every line’s calculation, and tracks credits, payments and overdue follow-up.',
  tagline: 'Free, open source subscription billing for B2B software and service businesses: plans, seats and usage turned into invoices that show every line’s calculation.',
  signInPath: '/signin',
  // The run site `rer deploy --site` publishes (deploy-site.json).
  runSite: `https://${site.domain}`,
  // An installed instance serves the Lobby at /.
  installedHome: 'lobby',
  theme: '/rer-theme.css',
  mark: '/brand/mark.svg',
  band: '/brand/band.svg',
  fonts: '/fonts/fonts.css',
  accentColor: branding.primaryColor,
}
