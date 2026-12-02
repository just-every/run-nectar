// Billing countries, their regions and the EU's VAT area. Nectar records what the owner declares; it never looks a
// tax rate, a registration or a customer's VAT number up.
import { insist } from './core'

/** ISO 3166-1 alpha-2, officially assigned codes. */
export const COUNTRY_CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR '
  + 'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP '
  + 'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT '
  + 'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW '
  + 'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG '
  + 'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ')

/** The 27 EU member states, whose businesses may reverse-charge VAT to a business customer in another member state. */
export const EU_VAT_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']

export const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY']
export const AU_STATES = ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA']
/** Countries whose billing region is chosen from a list; everywhere else it is free text and optional. */
export const REGION_LISTS: Record<string, string[]> = { US: US_STATES, AU: AU_STATES }

const names = new Intl.DisplayNames(['en'], { type: 'region' })
export const countryName = (code: string) => code ? names.of(code) ?? code : ''
export const COUNTRY_OPTIONS = COUNTRY_CODES.map(value => ({ value, label: countryName(value) })).sort((a, b) => a.label.localeCompare(b.label))

export function countryCode(value: string, error = 'unsupported_address_country') {
  const code = value.trim().toUpperCase()
  insist(COUNTRY_CODES.includes(code), error)
  return code
}

/** A VAT or tax number as the owner wrote it, without spaces, dots or dashes. */
export function taxNumber(value: string) {
  const number = value.replace(/[\s.-]/g, '').toUpperCase()
  insist(number.length <= 40 && /^[A-Z0-9+*]*$/.test(number), 'invalid_tax_number')
  return number
}
