import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import type { Readable } from 'node:stream'
import type { ResourcePage, ResourceProvider } from '../../types/types'
import {
  MAX_BYTES, PAGE_SIZE, invalid, mimeFromName, notFound, readLimited, toContents, tooLarge,
} from '../../helpers/utilities'

export interface S3Location {
  bucket: string
  prefix: string
}

const toUri = (bucket: string, key: string) =>
  `s3://${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`

export class S3Provider implements ResourceProvider {
  readonly name = 's3'
  readonly schemes = ['s3']
  readonly templates = [
    {
      uriTemplate: 's3://{bucket}/{+key}',
      name: 'S3 object',
      description: 'An object in an allowed S3 bucket or prefix',
    },
  ]

  constructor(
    private readonly locations: S3Location[],
    private readonly client: S3Client = new S3Client({
      // For MinIO, R2 and other S3-compatible stores.
      ...(process.env.S3_ENDPOINT
        ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true }
        : {}),
    }),
  ) {}

  async list(cursor?: string): Promise<ResourcePage> {
    const { i, token } = cursor ? JSON.parse(cursor) : { i: 0, token: undefined }
    const location = this.locations[i]
    if (!location) return { resources: [] }

    const page = await this.client.send(
      new ListObjectsV2Command({
        Bucket: location.bucket,
        Prefix: location.prefix,
        MaxKeys: PAGE_SIZE,
        ContinuationToken: token,
      }),
    )

    const resources = (page.Contents ?? [])
      .filter((o) => o.Key && !o.Key.endsWith('/'))
      .map((o) => ({
        uri: toUri(location.bucket, o.Key!),
        name: `${location.bucket}/${o.Key}`,
        mimeType: mimeFromName(o.Key!),
        size: o.Size,
      }))

    const next = page.NextContinuationToken
      ? { i, token: page.NextContinuationToken }
      : i + 1 < this.locations.length
        ? { i: i + 1 }
        : undefined

    return { resources, nextCursor: next && JSON.stringify(next) }
  }

  async read(uri: string) {
    const { bucket, key } = this.parse(uri)
    try {
      const object = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
      const body = object.Body as Readable
      if ((object.ContentLength ?? 0) > MAX_BYTES) {
        body.destroy()
        throw tooLarge()
      }
      const stored = object.ContentType
      const mimeType =
        stored && !/octet-stream/.test(stored) ? stored.split(';')[0]!.trim() : mimeFromName(key)
      return toContents(uri, await readLimited(body), mimeType)
    } catch (error) {
      if ((error as Error).name === 'NoSuchKey') throw notFound(uri)
      throw error
    }
  }

  private parse(uri: string) {
    const match = /^s3:\/\/([^/?#]+)\/(.+)$/i.exec(uri)
    if (!match) throw invalid(`Invalid S3 URI: ${uri}`)
    const bucket = match[1]!
    let key: string
    try {
      key = decodeURIComponent(match[2]!)
    } catch {
      throw invalid(`Invalid S3 URI: ${uri}`)
    }
    const traversal = key.split('/').some((part) => part === '.' || part === '..')
    const allowed = this.locations.some((l) => l.bucket === bucket && key.startsWith(l.prefix))
    if (traversal || !allowed) throw notFound(uri)
    return { bucket, key }
  }
}