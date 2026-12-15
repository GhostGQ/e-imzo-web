import { afterEach, describe, expect, it, vi } from 'vitest'

import { createEImzoCore } from '../src/core/EImzoCore'
import { keyIdCacheKey, memoryKeyIdStorage } from '../src/core/keyIdStorage'
import type { VendorCAPIWS, VendorEIMZOClient } from '../src/core/vendorGlobals'
import { defaultMockCertificates } from '../src/mock/MockEImzoCore'

function setup() {
  const cert = { ...defaultMockCertificates()[0]!, raw: {} }
  const keyIdStorage = memoryKeyIdStorage()
  const core = createEImzoCore({ apiKeys: {}, keyIdStorage })
  const loadKey = vi.fn<VendorEIMZOClient['loadKey']>()
    .mockImplementation((_raw, success) => success('key-' + loadKey.mock.calls.length))
  const createPkcs7 = vi.fn<VendorEIMZOClient['createPkcs7']>()
    .mockImplementation((id, _data, _timestamp, success) => success(id))
  vi.stubGlobal('EIMZOClient', { loadKey, createPkcs7 })
  return { cert, core, keyIdStorage, loadKey, createPkcs7 }
}

afterEach(() => vi.unstubAllGlobals())

describe('EImzoCore signing', () => {
  it('separates certificates with the same owner and discards the legacy key', async () => {
    const { cert, core, keyIdStorage, loadKey } = setup()
    const older = keyIdCacheKey(cert.TIN)
    keyIdStorage.set(older, 'ambiguous')
    const renewed = { ...cert, serialNumber: 'renewed', raw: {} }
    const token = { ...renewed, type: 'ftjc' as const, raw: {} }
    const otherFile = { ...cert, path: '/other', raw: {} }
    expect((await core.sign(cert, 'x')).pkcs7).toBe('key-1')
    expect((await core.sign(renewed, 'x')).pkcs7).toBe('key-2')
    expect((await core.sign(token, 'x')).pkcs7).toBe('key-3')
    expect((await core.sign(otherFile, 'x')).pkcs7).toBe('key-4')
    expect((await core.sign(cert, 'x')).pkcs7).toBe('key-1')
    expect(loadKey).toHaveBeenCalledTimes(4)
    expect(keyIdStorage.get(older)).toBeNull()
  })

  it('rejects expired, malformed and unsupported certificates before calling the vendor', async () => {
    const { cert, core, loadKey } = setup()
    for (const candidate of [
      { ...cert, validTo: new Date(0) },
      { ...cert, validFrom: new Date(NaN) },
      { ...cert, serialNumber: '' },
      { ...cert, raw: null },
      { ...cert, type: 'other' as typeof cert.type },
    ]) {
      await expect(core.sign(candidate, 'x')).rejects.toMatchObject({ code: 'INVALID_CERTIFICATE' })
    }
    expect(loadKey).not.toHaveBeenCalled()
  })

  it('evicts a failed cached id on an unidentified error and reloads on the next action', async () => {
    const { cert, core, loadKey, createPkcs7 } = setup()
    await core.sign(cert, 'x')
    createPkcs7.mockImplementationOnce((_id, _data, _ts, _ok, fail) => fail(null, 'unrecognized reason'))
    await expect(core.sign(cert, 'x')).rejects.toMatchObject({ code: 'UNKNOWN' })
    expect(loadKey).toHaveBeenCalledTimes(1)
    expect((await core.sign(cert, 'x')).pkcs7).toBe('key-2')
  })

  it.each(['BadPaddingException', 'Операция отменена'])('keeps the cached id after %s', async (reason) => {
    const { cert, core, loadKey, createPkcs7 } = setup()
    await core.sign(cert, 'x')
    createPkcs7.mockImplementationOnce((_id, _data, _ts, _ok, fail) => fail(null, reason))
    await expect(core.sign(cert, 'x')).rejects.toMatchObject({ reason })
    expect((await core.sign(cert, 'x')).pkcs7).toBe('key-1')
    expect(loadKey).toHaveBeenCalledTimes(1)
  })
})

describe('EImzoCore base64 encoding', () => {
  const pdf = 'JVBERi0xLjQK'

  function stubCapiws(reply: (args: unknown[]) => { success: boolean; pkcs7_64?: string; reason?: string }) {
    const callFunction = vi.fn<VendorCAPIWS['callFunction']>()
      .mockImplementation((def, onMessage) => onMessage({}, reply(def.arguments)))
    vi.stubGlobal('CAPIWS', { callFunction })
    return callFunction
  }

  it('sends the exact base64 string to create_pkcs7 on fresh and cached keys', async () => {
    const { cert, core, loadKey, createPkcs7 } = setup()
    const callFunction = stubCapiws((args) => ({ success: true, pkcs7_64: `sig:${args[1]}` }))
    expect(await core.sign(cert, pdf, { encoding: 'base64' })).toEqual({ pkcs7: 'sig:key-1', cert })
    expect(await core.sign(cert, pdf, { encoding: 'base64' })).toEqual({ pkcs7: 'sig:key-1', cert })
    expect(loadKey).toHaveBeenCalledTimes(1)
    expect(callFunction).toHaveBeenCalledTimes(2)
    for (const [def] of callFunction.mock.calls) {
      expect(def).toEqual({ plugin: 'pkcs7', name: 'create_pkcs7', arguments: [pdf, 'key-1', 'no'] })
    }
    expect(createPkcs7).not.toHaveBeenCalled()
  })

  it('accepts MIME-style base64 and sends it without whitespace', async () => {
    const { cert, core } = setup()
    const callFunction = stubCapiws(() => ({ success: true, pkcs7_64: 'sig' }))
    const clean = 'QUJD'.repeat(40)
    const mime = clean.match(/.{1,76}/g)!.join('\r\n') + '\r\n'
    await core.sign(cert, mime, { encoding: 'base64' })
    await core.sign(cert, mime, { encoding: 'base64' })
    await core.signWithUsbToken(mime, { encoding: 'base64' })
    expect(callFunction.mock.calls.map(([def]) => def.arguments[0])).toEqual([clean, clean, clean])
  })

  it('signs base64 with the USB token id', async () => {
    const { createPkcs7 } = setup()
    const core = createEImzoCore({ apiKeys: {}, usbTokenId: 'token' })
    const callFunction = stubCapiws(() => ({ success: true, pkcs7_64: 'usb-sig' }))
    expect(await core.signWithUsbToken(pdf, { encoding: 'base64' })).toEqual({ pkcs7: 'usb-sig' })
    expect(callFunction.mock.calls[0]![0].arguments).toEqual([pdf, 'token', 'no'])
    expect(createPkcs7).not.toHaveBeenCalled()
  })

  it('keeps utf8 (default) signing on the vendor createPkcs7 with raw data', async () => {
    const { cert, core, createPkcs7 } = setup()
    const callFunction = stubCapiws(() => ({ success: true }))
    await core.sign(cert, 'текст', { encoding: 'utf8' })
    await core.sign(cert, 'текст')
    await core.signWithUsbToken('текст')
    expect(createPkcs7.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([
      ['key-1', 'текст', null], ['key-1', 'текст', null], ['ckc', 'текст', null],
    ])
    expect(callFunction).not.toHaveBeenCalled()
  })

  it.each([
    ['empty', ''],
    ['data URL', 'data:application/pdf;base64,JVBERi0xLjQK'],
    ['whitespace only', ' \r\n\t '],
    ['bad chars', 'JVBE-i0xLjQK'],
    ['bad length', 'JVBERi0xLjQ'],
    ['not a string', 42 as unknown as string],
  ])('rejects %s before calling E-IMZO', async (_label, data) => {
    const { cert, core, loadKey, createPkcs7 } = setup()
    const callFunction = stubCapiws(() => ({ success: true }))
    await expect(core.sign(cert, data, { encoding: 'base64' })).rejects.toMatchObject({ code: 'INVALID_DATA' })
    await expect(core.signWithUsbToken(data, { encoding: 'base64' })).rejects.toMatchObject({ code: 'INVALID_DATA' })
    expect(loadKey).not.toHaveBeenCalled()
    expect(createPkcs7).not.toHaveBeenCalled()
    expect(callFunction).not.toHaveBeenCalled()
  })

  it('rejects an unknown encoding and explains the data URL prefix', async () => {
    const { cert, core, loadKey } = setup()
    await expect(core.sign(cert, pdf, { encoding: 'hex' as 'utf8' })).rejects.toMatchObject({ code: 'INVALID_DATA' })
    await expect(core.sign(cert, 'data:x;base64,AAAA', { encoding: 'base64' })).rejects.toThrow(/data:\.\.\.;base64,/)
    expect(loadKey).not.toHaveBeenCalled()
  })

  it.each([
    ['Операция отменена', 'USER_CANCELLED'],
    ['javax.crypto.BadPaddingException', 'WRONG_PASSWORD'],
  ])('maps failure reason %s', async (reason, code) => {
    const { core } = setup()
    stubCapiws(() => ({ success: false, reason }))
    await expect(core.signWithUsbToken(pdf, { encoding: 'base64' })).rejects.toMatchObject({ code, reason })
  })

  it('maps a socket error and a missing CAPIWS global', async () => {
    const { core } = setup()
    vi.stubGlobal('CAPIWS', {
      callFunction: (_d: unknown, _ok: unknown, onError: (e: unknown) => void) => onError({ isTrusted: true }),
    })
    await expect(core.signWithUsbToken(pdf, { encoding: 'base64' })).rejects.toMatchObject({ code: 'APP_NOT_RUNNING' })
    vi.stubGlobal('CAPIWS', undefined)
    await expect(core.signWithUsbToken(pdf, { encoding: 'base64' })).rejects.toMatchObject({ code: 'APP_NOT_RUNNING' })
  })
})
