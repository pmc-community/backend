import { GoogleAuth, OAuth2Client } from 'google-auth-library'
import { Readable } from 'node:stream'
import type { ResourcePage, ResourceProvider } from '../../types/types'
import {
  MAX_BYTES, PAGE_SIZE, invalid, notFound, readLimited, toContents, tooLarge,
} from '../../helpers/utilities'

const API = 'https://www.googleapis.com/drive/v3/files'
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly'
const FOLDER = 'application/vnd.google-apps.folder'
const SHORTCUT = 'application/vnd.google-apps.shortcut'

/** Google-native files have no bytes of their own, so they are exported. */
const EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/markdown',
  'application/vnd.google-apps.spreadsheet': 'text/csv', // first sheet only
  'application/vnd.google-apps.presentation': 'text/plain',
  'application/vnd.google-apps.drawing': 'image/png',
  'application/vnd.google-apps.script': 'application/vnd.google-apps.script+json',
}

interface DriveFile {
  id: string
  name: string
  mimeType: string
  size?: string
  parents?: string[]
  trashed?: boolean
}

export type TokenSource = () => Promise<string>

/** Uses an OAuth refresh token if configured, otherwise a service account / ADC. */
export function googleTokenSource(): TokenSource {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN } = process.env
  if (GOOGLE_REFRESH_TOKEN) {
    const client = new OAuth2Client({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
    })
    client.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN })
    return async () => required((await client.getAccessToken()).token)
  }
  const auth = new GoogleAuth({ scopes: [SCOPE] })
  return async () => required(await auth.getAccessToken())
}

function required(token: string | null | undefined): string {
  if (!token) throw new Error('Could not obtain a Google access token')
  return token
}

export class GoogleDriveProvider implements ResourceProvider {
  readonly name = 'gdrive'
  readonly schemes = ['gdrive']
  readonly templates = [
    {
      uriTemplate: 'gdrive:///{fileId}',
      name: 'Google Drive file',
      description: 'A Drive file by ID. Docs export as Markdown, Sheets as CSV.',
    },
  ]

  /** With folderIds set, only the direct children of those folders are exposed. */
  constructor(
    private readonly folderIds: string[] = [],
    private readonly getToken: TokenSource = googleTokenSource(),
  ) {
    if (!folderIds.every((id) => /^[\w-]+$/.test(id))) {
      throw new Error('GDRIVE_FOLDER_IDS contains an invalid folder ID')
    }
  }

  async list(cursor?: string): Promise<ResourcePage> {
    const query = ['trashed = false', `mimeType != '${FOLDER}'`, `mimeType != '${SHORTCUT}'`]
    if (this.folderIds.length) {
      query.push(`(${this.folderIds.map((id) => `'${id}' in parents`).join(' or ')})`)
    }
    const params = new URLSearchParams({
      q: query.join(' and '),
      pageSize: String(PAGE_SIZE),
      fields: 'nextPageToken, files(id, name, mimeType, size)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })
    if (cursor) params.set('pageToken', cursor)

    const response = await this.request(`${API}?${params}`)
    const data = (await response.json()) as { files?: DriveFile[]; nextPageToken?: string }

    return {
      resources: (data.files ?? []).map((f) => ({
        uri: `gdrive:///${f.id}`,
        name: f.name,
        mimeType: EXPORTS[f.mimeType] ?? f.mimeType,
        size: f.size ? Number(f.size) : undefined,
      })),
      nextCursor: data.nextPageToken,
    }
  }

  async read(uri: string) {
    const id = /^gdrive:\/\/\/([\w-]+)$/.exec(uri)?.[1]
    if (!id) throw invalid(`Invalid Google Drive URI: ${uri}`)

    const params = new URLSearchParams({
      fields: 'id, name, mimeType, size, parents, trashed',
      supportsAllDrives: 'true',
    })
    const file = (await (await this.request(`${API}/${id}?${params}`, uri)).json()) as DriveFile

    const outside =
      this.folderIds.length > 0 && !file.parents?.some((p) => this.folderIds.includes(p))
    if (file.trashed || outside) throw notFound(uri)
    if (Number(file.size ?? 0) > MAX_BYTES) throw tooLarge()

    const exportType = EXPORTS[file.mimeType]
    if (!exportType && file.mimeType.startsWith('application/vnd.google-apps.')) {
      throw invalid(`Unsupported Google file type: ${file.mimeType}`)
    }
    const url = exportType
      ? `${API}/${id}/export?${new URLSearchParams({ mimeType: exportType })}`
      : `${API}/${id}?alt=media&supportsAllDrives=true`

    const response = await this.request(url, uri)
    const bytes = response.body
      ? await readLimited(Readable.fromWeb(response.body as any))
      : Buffer.alloc(0)
    return toContents(uri, bytes, exportType ?? file.mimeType)
  }

  private async request(url: string, uri?: string): Promise<Response> {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${await this.getToken()}` },
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 404 && uri) throw notFound(uri)
    if (!response.ok) {
      throw new Error(`Drive API ${response.status}: ${await response.text()}`)
    }
    return response
  }
}