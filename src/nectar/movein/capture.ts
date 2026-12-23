import { Buffer } from 'node:buffer'
import { canonicalJson, sha256, type SourceBundle, type Json } from '../../modules/import-kit/src/d1/index'
import { insist, NectarError, type Row } from '../core'
import type { Input } from '../input'
import type { MoveSource } from './sources'

const FILE_BYTES = 6_000_000
/** One field for all the files of a capture, each known by its name. */
export const CAPTURE_FIELD = 'capture'

export interface Preview {
  source: MoveSource
  fingerprint: string
  counts: Json
  create: Record<string, number>
  mapped?: { location: string; targets: string[]; existing: boolean }[]
  rejected: { location: string; reason: string }[]
  attention: { location: string; reason: string }[]
  coverage: { file: string; manifest: number | null; found: number; complete: boolean }[]
  gaps: string[]
  carry: Record<string, string>
}

interface KitFile { filename: string; bytes: Uint8Array }

async function kitFile(input: Input, name: string, optional: boolean): Promise<KitFile | null> {
  if (input.has(`${name}_b64`)) {
    const base64 = input.text(`${name}_b64`, { max: Infinity })
    insist(base64.length <= Math.ceil(FILE_BYTES / 3) * 4, 'file_size', 400, { file: name, bytes: Math.floor(base64.length * 3 / 4), limitBytes: FILE_BYTES })
    insist(/^[A-Za-z0-9+/]*={0,2}$/.test(base64), 'invalid_base64')
    let bytes: Buffer
    try { bytes = Buffer.from(atob(base64), 'latin1') }
    catch { throw new NectarError('invalid_base64') }
    insist(bytes.length > 0 && bytes.length <= FILE_BYTES, 'file_size')
    return { filename: input.text(`${name}_name`, { max: 200 }), bytes }
  }
  const file = await input.file(name, { optional, maxBytes: FILE_BYTES })
  return file ? { filename: file.filename, bytes: file.bytes } : null
}

export async function readCapture<Name extends string>(input: Input, names: readonly Name[], required: readonly Name[]) {
  const files = {} as Record<Name, KitFile | null>
  const carry: Record<string, string> = {}
  const artifacts: SourceBundle['artifacts'] = []
  const parsed = {} as Record<Name, any>
  const hashes = {} as Record<Name, string>
  const together = input.filesTogether(CAPTURE_FIELD)
  for (const filename of together.keys()) insist((names as readonly string[]).includes(filename.replace(/\.json$/i, '')), 'unknown_capture_file', 400, { file: filename, expected: names.map(name => `${name}.json`) })
  for (const name of names) {
    const chosen = together.get(`${name}.json`)
    insist(!chosen || chosen.size <= FILE_BYTES, 'file_size', 400, { file: name, bytes: chosen?.size ?? 0, limitBytes: FILE_BYTES })
    const file = files[name] = chosen ? { filename: `${name}.json`, bytes: new Uint8Array(await chosen.arrayBuffer()) } : await kitFile(input, name, !required.includes(name))
    if (!file) continue
    const base64 = Buffer.from(file.bytes).toString('base64')
    hashes[name] = sha256(file.bytes)
    artifacts.push({ name: file.filename, sha256: hashes[name], size: file.bytes.length, original: { status: 'available', base64 } })
    carry[`${name}_b64`] = base64
    carry[`${name}_name`] = file.filename
    try { parsed[name] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)) }
    catch { throw new NectarError('invalid_json_file', 400, { file: name }) }
  }
  return { files, carry, artifacts, parsed, hashes }
}

/** Conflicting duplicates cannot influence relationship lookups before planning. */
export function duplicateCapturedSource(rows: Row[]): string | null {
  const seen = new Map<string, string>()
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id.trim()) return 'source object has no id'
    const json = canonicalJson(row), previous = seen.get(row.id)
    if (previous !== undefined && previous !== json) return `conflicting duplicate source id ${row.id}`
    seen.set(row.id, json)
  }
  return null
}
