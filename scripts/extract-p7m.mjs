#!/usr/bin/env node
// Extracts the signed content from an E-IMZO attached PKCS#7 (.p7m) file.
//
// Usage: node scripts/extract-p7m.mjs <in.p7m> <out.file>
//
// The input may be DER or base64 text. Only the content is extracted.
// This script does NOT verify the signature. E-IMZO uses Uzbek national
// algorithms that OpenSSL does not support, so verification needs the
// E-IMZO Server / backend.
import { readFileSync, writeFileSync } from 'node:fs'

const [inPath, outPath] = process.argv.slice(2)
if (!inPath || !outPath) {
  console.error('Usage: node scripts/extract-p7m.mjs <in.p7m> <out.file>')
  console.error('Extracts content only; does NOT verify the signature.')
  process.exit(1)
}

let buf = readFileSync(inPath)
if (buf[0] !== 0x30) {
  // Not DER: try base64 text (whitespace ignored).
  buf = Buffer.from(buf.toString('latin1').replace(/\s+/g, ''), 'base64')
  if (buf[0] !== 0x30) {
    console.error('Input is neither DER nor base64 PKCS#7.')
    process.exit(1)
  }
}

// Minimal BER reader: returns {tag, cons, start, len (or -1), hdr}
function hdr(p) {
  if (p >= buf.length) throw new Error('truncated BER data')
  const tag = buf[p]; let q = p + 1; let len = buf[q++]
  if (len === 0x80) len = -1
  else if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[q++] }
  return { tag, cons: (tag & 0x20) !== 0, start: q, len }
}
function end(p) { // offset after element at p
  const h = hdr(p)
  if (h.len >= 0) return h.start + h.len
  let q = h.start
  while (!(buf[q] === 0 && buf[q + 1] === 0)) q = end(q)
  return q + 2
}
function children(p) {
  const h = hdr(p), out = []; let q = h.start
  const stop = h.len >= 0 ? h.start + h.len : Infinity
  while (q < stop && !(h.len < 0 && buf[q] === 0 && buf[q + 1] === 0)) { out.push(q); q = end(q) }
  return out
}
function octets(p) { // flatten (possibly constructed) OCTET STRING
  const h = hdr(p)
  if (!h.cons) return [buf.subarray(h.start, h.start + h.len)]
  return children(p).flatMap(octets)
}

try {
  const ct = hdr(children(0)[0])                          // contentType must be signedData (1.2.840.113549.1.7.2)
  const signedOid = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x02])
  if (ct.tag !== 0x06 || !buf.subarray(ct.start, ct.start + ct.len).equals(signedOid)) {
    throw new Error('ContentInfo is not signedData')
  }
  const signedData = children(children(0)[1])[0]          // ContentInfo -> [0] -> SignedData
  const encap = children(signedData)[2]                   // version, digestAlgs, encapContentInfo
  const eContent = children(children(encap)[1])[0]        // [0] -> OCTET STRING
  if (eContent === undefined) {
    console.error('No attached content (detached signature). Nothing to extract.')
    process.exit(1)
  }
  writeFileSync(outPath, Buffer.concat(octets(eContent)))
  console.log(`Extracted content to ${outPath}`)
} catch (err) {
  console.error(`Not a SignedData ContentInfo or malformed PKCS#7: ${err.message}`)
  process.exit(1)
}
