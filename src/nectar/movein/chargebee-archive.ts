// Open ordinary Chargebee archives in memory. Retain only inspected CSV members.
import { Uint8ArrayReader, ZipReader } from '@zip.js/zip.js/lib/zip-core-custom.js'
import { Buffer } from 'node:buffer'
import { insist, NectarError } from '../core'
import type { KitFile } from './capture'

export const dashboardBytes = 6_000_000

export async function dashboardFiles(upload: KitFile, remaining: number): Promise<KitFile[]> {
  if (/\.csv$/i.test(upload.filename)) {
    insist(upload.bytes.length <= remaining, 'chargebee_export_too_large', 413)
    return [upload]
  }
  insist(/\.zip$/i.test(upload.filename), 'chargebee_csv_or_zip_required', 422)
  const zip = new ZipReader(new Uint8ArrayReader(upload.bytes), {
    useWebWorkers: false, checkCrc32: true, checkOverlappingEntry: true,
  })
  const files: KitFile[] = []
  let entries = 0
  try {
    for await (const entry of zip.getEntriesGenerator()) {
      insist(++entries <= 64, 'chargebee_too_many_archive_entries', 413)
      if (entry.directory) continue
      const filename = entry.filename.split('/').at(-1)!
      insist(/\.csv$/i.test(filename) && filename.length <= 200 && !/[\\\x00-\x1f]/.test(filename), 'chargebee_expected_csv_member', 422, { file: filename })
      insist(!entry.encrypted && [0, 8].includes(entry.compressionMethod), 'unsupported_chargebee_zip_entry', 422)
      insist(entry.uncompressedSize <= remaining, 'chargebee_export_too_large', 413)
      const chunks: Uint8Array[] = []
      let length = 0
      await entry.getData(new WritableStream<Uint8Array>({ write(chunk) {
        length += chunk.length
        insist(length <= entry.uncompressedSize && length <= remaining, 'chargebee_export_too_large', 413)
        chunks.push(chunk)
      } }))
      insist(length === entry.uncompressedSize, 'invalid_chargebee_zip', 422)
      files.push({ filename, bytes: Buffer.concat(chunks, length) })
      remaining -= length
    }
    insist(files.length, 'chargebee_empty_zip', 422)
    return files
  } catch (error) {
    if (error instanceof NectarError) throw error
    throw new NectarError('invalid_chargebee_zip', 422)
  } finally {
    await zip.close()
  }
}
