import { EImzoError } from './errors'
import type { SignOptions } from './types'

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

/**
 * Resolve the signing encoding and the data to send. utf8 data is returned as is (not
 * validated). base64 data has all whitespace stripped (MIME line breaks are accepted) and is
 * validated before any E-IMZO call.
 */
export function normalizeSignData(
  data: unknown,
  options?: SignOptions
): { encoding: 'utf8' | 'base64'; data: string } {
  const encoding = options?.encoding ?? 'utf8'
  if (encoding === 'utf8') return { encoding, data: data as string }
  if (encoding !== 'base64') {
    throw new EImzoError('INVALID_DATA', `Unsupported encoding: ${String(encoding)}. Use 'utf8' or 'base64'.`)
  }
  if (typeof data !== 'string') {
    throw new EImzoError('INVALID_DATA', 'Base64 data must be a string.')
  }
  const clean = data.replace(/\s+/g, '')
  if (clean === '') {
    throw new EImzoError('INVALID_DATA', 'Base64 data must not be empty.')
  }
  if (clean.startsWith('data:')) {
    throw new EImzoError('INVALID_DATA', "Base64 data must not be a data URL. Strip the 'data:...;base64,' prefix.")
  }
  if (clean.length % 4 !== 0 || !BASE64_RE.test(clean)) {
    throw new EImzoError('INVALID_DATA', 'Data is not valid base64 (standard alphabet, padded).')
  }
  return { encoding, data: clean }
}
