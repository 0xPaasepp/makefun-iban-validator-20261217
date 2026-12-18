// Fastest Bulk IBAN Checksum Validator in Node.
//
// One pass over the input bytes, two characters at a time. The head
// (country code + check digits) is deferred: the body accumulates
// its numeric value with the mod-97 reduction postponed until the
// running value nears the exact-integer limit (2^53), and the head
// is folded in at the end of the line as body * 10^6 + head, taken
// mod 97 (10^6 mod 97 = 27). A 65536-entry table keyed by a byte
// pair packs everything the body loop needs for that pair into one
// integer: (decimal width * 4096 + value) * 4 + character count,
// where digits are one digit wide and letters two, and a space
// contributes width 1, value 0 and no character. Pairs holding any
// other byte miss the table and fall back to single characters,
// which is also where a bad byte ends the line. Lines that cannot
// be valid (bad head, bad character, over-long) jump straight to
// the next newline with the native indexOf instead of being walked
// byte by byte. Answers are written into a preallocated buffer,
// never built as strings. CommonJS require avoids the ES-module
// reparse Node otherwise does for a .ts entrypoint using import.

const { readFileSync, readdirSync, writeFileSync } = require('node:fs');

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const name = readdirSync(inDir)[0];
  const buf = readFileSync(inDir + '/' + name);
  const n = buf.length;

  // val[b]: 0-9 for digits, 10-35 for letters (either case), else
  // -1. mult[b]: the value's decimal width, 10 or 100.
  const val = new Int16Array(256).fill(-1);
  const mult = new Int16Array(256);
  for (let c = 48; c <= 57; c++) { val[c] = c - 48; mult[c] = 10; }
  for (let c = 65; c <= 90; c++) { val[c] = c - 55; mult[c] = 100; }
  for (let c = 97; c <= 122; c++) { val[c] = c - 87; mult[c] = 100; }

  // Pair table, built by character id: 0 is space, 1-10 the digits,
  // 11-36 the letters (value id - 1). Each id pair is stored under
  // its upper-case bytes and copied to the lower-case spellings.
  const pair = new Int32Array(65536).fill(-1);
  const byte = new Int16Array(37);
  const pv = new Int16Array(37);
  const pm = new Int16Array(37);
  byte[0] = 32;
  pm[0] = 1;
  for (let k = 1; k <= 10; k++) { byte[k] = 47 + k; pv[k] = k - 1; pm[k] = 10; }
  for (let k = 11; k <= 36; k++) { byte[k] = 54 + k; pv[k] = k - 1; pm[k] = 100; }
  for (let a = 0; a < 37; a++) {
    for (let b = 0; b < 37; b++) {
      const enc = (pm[a] * pm[b] * 4096 + pv[a] * pm[b] + pv[b]) * 4 +
        (a ? 1 : 0) + (b ? 1 : 0);
      const ba = byte[a];
      const bb = byte[b];
      pair[ba | (bb << 8)] = enc;
      if (ba >= 65) pair[(ba + 32) | (bb << 8)] = enc;
      if (bb >= 65) pair[ba | ((bb + 32) << 8)] = enc;
      if (ba >= 65 && bb >= 65) pair[(ba + 32) | ((bb + 32) << 8)] = enc;
    }
  }

  let out = Buffer.allocUnsafe(Math.max(1 << 20, n));
  let o = 0;
  let i = 0;

  while (i < n) {
    if (o + 11 > out.length) {
      const bigger = Buffer.allocUnsafe(out.length * 2);
      out.copy(bigger);
      out = bigger;
    }

    // Head: the first two non-space bytes must be ASCII letters,
    // the next two digits. Fewer than two leading letters is
    // XX INVALID; a letter in the check digits is CC INVALID.
    let c = buf[i];
    while (c === 32) c = buf[++i];
    const v1 = val[c];
    if (!(v1 >= 10)) {
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      if (c === 10) { i++; continue; }
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    const cc1 = c & 223;
    c = buf[++i];
    while (c === 32) c = buf[++i];
    const v2 = val[c];
    if (!(v2 >= 10)) {
      out[o] = 88; out[o + 1] = 88; out[o + 2] = 32;
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
      if (c === 10) { i++; continue; }
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    const cc2 = c & 223;
    c = buf[++i];
    while (c === 32) c = buf[++i];
    let head = (v1 * 100 + v2) * 100;
    let ok = c >= 48 && c <= 57;
    if (ok) {
      head += (c - 48) * 10;
      c = buf[++i];
      while (c === 32) c = buf[++i];
      ok = c >= 48 && c <= 57;
      if (ok) head += c - 48;
    }

    // Body: accumulate pairs until the newline, a bad byte, or
    // length 35. acc stays exact: it is reduced before a pair can
    // push it past 2^53 (pair width at most 10000), and likewise
    // before a single character (width at most 100).
    let len = 4;
    let acc = 0;
    if (ok) {
      i++;
      for (;;) {
        if (i >= n) break;
        c = buf[i];
        if (c === 10) { i++; break; }
        if (c === 32) { i++; continue; }
        if (i + 1 < n) {
          const enc = pair[c | (buf[i + 1] << 8)];
          if (enc >= 0) {
            len += enc & 3;
            if (len > 34) { ok = false; break; }
            if (acc > 900719925474) acc %= 97;
            const t = enc >> 2;
            acc = acc * (t >> 12) + (t & 4095);
            i += 2;
            continue;
          }
        }
        const v = val[c];
        if (v < 0) { ok = false; break; }
        if (++len > 34) { ok = false; break; }
        if (acc > 90071992547409) acc %= 97;
        acc = acc * mult[c] + v;
        i++;
      }
      if (!ok) {
        const nl = buf.indexOf(10, i);
        i = nl < 0 ? n : nl + 1;
      }
    } else if (c === 10) {
      i++;
    } else {
      const nl = buf.indexOf(10, i);
      i = nl < 0 ? n : nl + 1;
    }

    out[o] = cc1; out[o + 1] = cc2; out[o + 2] = 32;
    if (ok && len >= 15 && len <= 34 &&
        ((acc % 97) * 27 + head) % 97 === 1) {
      out[o + 3] = 86; out[o + 4] = 65; out[o + 5] = 76; out[o + 6] = 73;
      out[o + 7] = 68; out[o + 8] = 10;
      o += 9;
    } else {
      out[o + 3] = 73; out[o + 4] = 78; out[o + 5] = 86; out[o + 6] = 65;
      out[o + 7] = 76; out[o + 8] = 73; out[o + 9] = 68; out[o + 10] = 10;
      o += 11;
    }
  }

  writeFileSync(outDir + '/' + name.replace(/\.in$/, '.out'),
    out.subarray(0, o));
}

main();
