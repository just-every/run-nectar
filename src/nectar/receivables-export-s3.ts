import { AwsClient } from 'aws4fetch'
import type { Bindings } from '../auth.server'
import { fingerprint, insist, parseJson, sha256Hex } from './core'
import { isDate } from './dates'

interface S3Settings {
  endpoint: string
  bucket: string
  prefix: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

export function receivablesBucket(env: Bindings) {
  if (env.RER_DEMO === '1') return null
  const settings = parseJson<Partial<S3Settings> | null>(env.NECTAR_RECEIVABLES_S3, null)
  if (typeof settings?.endpoint !== 'string') return null
  const endpoint = URL.parse(settings.endpoint)
  if (!endpoint || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') return null
  const local = env.AUTH_LOCAL === 'true' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
  if (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:')) return null
  const { bucket, prefix, region, accessKeyId, secretAccessKey, sessionToken } = settings
  if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return null
  if (typeof prefix !== 'string' || prefix.length > 200 || !/^[\w-]+(?:\/[\w-]+)*$/.test(prefix)) return null
  if (typeof region !== 'string' || !/^[a-z0-9-]{1,64}$/.test(region)) return null
  if (typeof accessKeyId !== 'string' || !/^[\w-]+$/.test(accessKeyId) ||
    typeof secretAccessKey !== 'string' || !secretAccessKey.trim() ||
    (sessionToken !== undefined && (typeof sessionToken !== 'string' || !sessionToken.trim()))) return null
  return { endpoint: endpoint.origin, bucket, prefix, region, accessKeyId, secretAccessKey, sessionToken }
}

type Bucket = NonNullable<ReturnType<typeof receivablesBucket>>

export async function exportDestination(bucket: Bucket, period: string) {
  return {
    id: await fingerprint([bucket.endpoint, bucket.bucket, bucket.prefix]),
    key: `${bucket.prefix}/nectar-receivables/v1/${period}.json`,
  }
}

/** A retry may confirm an earlier ambiguous PUT, but never replace its bytes. */
export async function publishReceivables(bucket: Bucket, key: string, id: string, asOf: string, body: string) {
  const client = new AwsClient({ ...bucket, service: 's3', retries: 0 })
  const url = `${bucket.endpoint}/${bucket.bucket}/${key}`
  const response = await client.fetch(url, {
    method: 'PUT', body, redirect: 'manual', signal: AbortSignal.timeout(20_000),
    headers: {
      'content-type': 'application/json',
      'if-none-match': '*',
      'x-amz-content-sha256': await sha256Hex(body),
      'x-amz-meta-nectar-run': id,
      'x-amz-meta-nectar-as-of': asOf,
    },
  })
  await response.body?.cancel()
  if (response.ok) return asOf
  insist(response.status === 412, `bucket_http_${response.status}`)
  const existing = await client.fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(20_000) })
  insist(existing.ok, `bucket_head_http_${existing.status}`)
  const captured = existing.headers.get('x-amz-meta-nectar-as-of')
  insist(existing.headers.get('x-amz-meta-nectar-run') === id && isDate(captured), 'bucket_object_conflict')
  return captured
}
