// Computes the byte tables of lib/rtc/aes_cm.blood and checks them on every input: `node tools/aes_tables.mjs`.
//
// The method is Hamburg, "Accelerating AES with Vector Permute Instructions" (CHES 2009). A byte of AES's field
// is h*t + l, with h and l in the field of 16 elements and t*t = t + nu. Its inverse then takes only lookups of 16
// entries and XOR, which a byte shuffle does in constant time.
import assert from 'node:assert/strict';

const xtime = (a) => ((a << 1) ^ (a & 0x80 ? 0x11b : 0)) & 0xff;
const mul = (a, b) => (b === 0 ? 0 : mul(xtime(a), b >> 1) ^ (b & 1 ? a : 0));
const bytes = [...Array(256).keys()];
const inverse = (a) => (a === 0 ? 0 : bytes.find((b) => mul(a, b) === 1));
/** The linear part of the S-box (FIPS 197, section 5.1.1), without the constant 0x63. */
const affine = (a) => [0, 1, 2, 3, 4].reduce((out, n) => out ^ (((a << n) | (a >> (8 - n))) & 0xff), 0);

// The subfield of 16 elements, a basis of it, and t.
const subfield = bytes.filter((a) => [1, 2, 3, 4].reduce((x) => mul(x, x), a) === a);
const basis = [];
const elements = () => bytes.slice(0, 1 << basis.length)
  .map((n) => basis.reduce((sum, e, bit) => sum ^ (n & (1 << bit) ? e : 0), 0));
for (const e of subfield) if (basis.length < 4 && !elements().includes(e)) basis.push(e);
const element = elements();
const nibble = (e) => element.indexOf(e);
const t = bytes.find((a) => !subfield.includes(a) && subfield.includes(mul(a, a) ^ a));
const nu = mul(t, t) ^ t;

/** A byte in the basis the rounds work in: nu*h in the high half, l in the low one. */
const into = bytes.slice();
for (const h of subfield) for (const l of subfield) into[mul(h, t) ^ l] = (nibble(mul(nu, h)) << 4) | nibble(l);

const NONE = 0x80;
const over = (c) => element.map((e) => (e === 0 ? NONE : nibble(mul(c, inverse(e)))));
const inv = over(1);
const overNu = over(inverse(nu));
// The inverse of the byte is u(1 / io) ^ t_(1 / jo).
const u = (x) => mul(x, mul(1 ^ nu, t) ^ 1);
const v = (x) => mul(x, mul(nu, t));
const output = (part, linear) => element.map((e) => linear(part(inverse(e))));

const sbox = (a) => affine(inverse(a));
const tables = {
  INTO_LOW: element.map((_, n) => into[n]),
  INTO_HIGH: element.map((_, n) => into[n << 4]),
  INVERSE: inv,
  INVERSE_OVER_NU: overNu,
  ONE_U: output(u, (x) => into[affine(x)]),
  ONE_V: output(v, (x) => into[affine(x)]),
  TWO_U: output(u, (x) => into[xtime(affine(x))]),
  TWO_V: output(v, (x) => into[xtime(affine(x))]),
  LAST_U: output(u, affine),
  LAST_V: output(v, affine),
};

// The rounds, on every byte.
const shuffle = (table, i) => (i < 16 ? table[i] : 0);
for (const a of bytes) {
  const x = tables.INTO_LOW[a & 15] ^ tables.INTO_HIGH[a >> 4];
  assert.equal(x, into[a]);
  const i = x >> 4;
  const k = x & 15;
  const j = i ^ k;
  const share = shuffle(overNu, k);
  const io = shuffle(inv, shuffle(inv, i) ^ share) ^ j;
  const jo = shuffle(inv, shuffle(inv, j) ^ share) ^ i;
  const out = (name) => shuffle(tables[`${name}_U`], io) ^ shuffle(tables[`${name}_V`], jo);
  assert.equal(out('ONE'), into[sbox(a)]);
  assert.equal(out('TWO'), into[xtime(sbox(a))]);
  assert.equal(out('LAST'), sbox(a));
}

// ShiftRows, and then byte `turn` further down the same column.
for (const turn of [0, 1, 2, 3]) {
  tables[`SHIFT_${turn}`] = [...Array(16).keys()].map((n) => {
    const row = (n % 4 + turn) % 4;
    const column = (Math.floor(n / 4) + row) % 4;
    return row + 4 * column;
  });
}

const hex = (b) => `0x${b.toString(16).padStart(2, '0')}`;
for (const [name, table] of Object.entries(tables)) {
  const half = [table.slice(0, 8), table.slice(8)].map((row) => `    ${row.map(hex).join(', ')},`).join('\n');
  console.log(`priv const ${name}: [u8; 32] = [\n${half}\n${half}\n]`);
}
