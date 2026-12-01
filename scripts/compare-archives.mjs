import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { isDeepStrictEqual } from 'node:util'
import { readArchive } from '@runeditrun/rer/modules/portability'

async function inspect(path) {
  const stream = createReadStream(path)
  const rowids = createHash('sha256')
  let manifest, closing
  try {
    for await (const record of readArchive(Readable.toWeb(stream))) {
      if (record.kind === 'manifest') manifest = record
      if (record.kind === 'part') {
        // The runtime's content digest covers row values, but omits implicit
        // SQLite rowids, which the importer also restores.
        for (const item of record.items) {
          if (item.kind === 'row' && item.rowid !== undefined) rowids.update(`${JSON.stringify([item.table, item.index, item.rowid])}\n`)
        }
      }
      if (record.kind === 'closing') closing = record
    }
  } finally {
    stream.destroy()
  }
  return {
    product: manifest.product,
    schema: manifest.schema,
    tables: manifest.tables,
    schemaObjects: manifest.schemaObjects,
    migrations: manifest.migrations,
    migrationLedger: manifest.migrationLedger,
    excludedTables: manifest.excludedTables,
    excludedColumns: manifest.excludedColumns,
    contentHash: closing.contentHash,
    rowids: rowids.digest('hex'),
  }
}

const [before, after, ...extra] = process.argv.slice(2)
if (!before || !after || extra.length) {
  console.error('Usage: node scripts/compare-archives.mjs BEFORE.rer AFTER.rer')
  process.exitCode = 2
} else {
  try {
    const [source, restored] = await Promise.all([inspect(before), inspect(after)])
    if (isDeepStrictEqual(source, restored)) console.log('Both archives verified. Portable content and schema match.')
    else {
      console.error('Both archives verified. Portable content, schema, or exclusions differ.')
      process.exitCode = 1
    }
  } catch {
    console.error('Could not verify both archives. Check file access and archive integrity.')
    process.exitCode = 2
  }
}
