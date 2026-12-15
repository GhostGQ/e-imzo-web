import { describe, expect, it } from 'vitest'

import { EImzoError } from '../src/core/errors'
import { MockEImzoCore } from '../src/mock/MockEImzoCore'

describe('MockEImzoCore', () => {
  it('init + listCertificates + sign returns a pkcs7', async () => {
    const core = new MockEImzoCore({ latencyMs: 0 })
    await core.init()
    const certs = await core.listCertificates()
    expect(certs.length).toBeGreaterThan(0)
    const first = certs[0]!
    const res = await core.sign(first, 'challenge-123')
    expect(typeof res.pkcs7).toBe('string')
    expect(res.pkcs7.length).toBeGreaterThan(0)
    expect(res.cert).toBe(first)
  })

  it('signWithUsbToken returns a pkcs7 with no cert', async () => {
    const core = new MockEImzoCore({ latencyMs: 0 })
    const res = await core.signWithUsbToken('c')
    expect(res.cert).toBeUndefined()
    expect(res.pkcs7.length).toBeGreaterThan(0)
  })

  it('failWith makes signing reject with the given code', async () => {
    const core = new MockEImzoCore({ latencyMs: 0, failWith: 'WRONG_PASSWORD' })
    const certs = await core.listCertificates()
    await expect(core.sign(certs[0]!, 'x')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' })
    await expect(core.sign(certs[0]!, 'x')).rejects.toBeInstanceOf(EImzoError)
  })

  it('ships an expired fixture for status UI', async () => {
    const core = new MockEImzoCore({ latencyMs: 0 })
    const certs = await core.listCertificates()
    expect(certs.some((c) => c.validTo.getTime() < Date.now())).toBe(true)
  })

  it('signs base64 with a distinct mock pkcs7 and keeps utf8 output unchanged', async () => {
    const core = new MockEImzoCore({ latencyMs: 0 })
    const cert = (await core.listCertificates())[0]!
    const decode = (s: string) => atob(s)
    expect(decode((await core.sign(cert, 'JVBERi0xLjQK', { encoding: 'base64' })).pkcs7))
      .toMatch(/^MOCK:b64:5F1A2B3C4D5E6F70:JVBERi0xLjQK:/)
    expect(decode((await core.signWithUsbToken('JVBERi0xLjQK', { encoding: 'base64' })).pkcs7))
      .toMatch(/^MOCK:b64:usb:JVBERi0xLjQK:/)
    expect(decode((await core.sign(cert, 'text')).pkcs7)).toMatch(/^MOCK:5F1A2B3C4D5E6F70:text:/)
    expect(decode((await core.signWithUsbToken('text', { encoding: 'utf8' })).pkcs7)).toMatch(/^MOCK:usb:text:/)
  })

  it('validates base64 data like the real core', async () => {
    const core = new MockEImzoCore({ latencyMs: 0 })
    const cert = (await core.listCertificates())[0]!
    expect(atob((await core.signWithUsbToken('AA\r\nAA', { encoding: 'base64' })).pkcs7))
      .toMatch(/^MOCK:b64:usb:AAAA:/)
    for (const bad of ['', ' \n ', 'data:application/pdf;base64,AAAA', 'AA*A', 'AAA']) {
      await expect(core.sign(cert, bad, { encoding: 'base64' })).rejects.toMatchObject({ code: 'INVALID_DATA' })
      await expect(core.signWithUsbToken(bad, { encoding: 'base64' })).rejects.toMatchObject({ code: 'INVALID_DATA' })
    }
  })
})
