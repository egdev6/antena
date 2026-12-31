// A minimal TrueType font: every character up to U+017F is blank and equally narrow, so any text
// wraps differently than with a system font. The repository ships no fonts (pnpm fonts fetches them).
const GLYPHS = 0x180, UNITS = 1000, ADVANCE = 250, ASCENT = 800, DESCENT = -200;
const u16 = (...values) => { const b = Buffer.alloc(values.length * 2); values.forEach((v, i) => b.writeUInt16BE(v & 0xffff, i * 2)); return b; };
const u32 = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4)); return b; };
const pad = b => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)]);
const sum = b => { let n = 0; for (let i = 0; i < b.length; i += 4) n = (n + b.readUInt32BE(i)) >>> 0; return n; };

export function tinyFont() {
  // one cmap segment maps each character to the glyph with its own number
  const segment = u16(4, 32, 0, 4, 4, 1, 0, GLYPHS - 1, 0xffff, 0, 0x20, 0xffff, 0, 1, 0, 0);
  const family = Buffer.from('Tiny', 'utf16le').swap16();
  const tables = {
    'OS/2': Buffer.concat([u16(3, ADVANCE, 600, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0), Buffer.alloc(10), u32(1, 0, 0, 0), Buffer.from('TEST'),
      u16(0x40, 0x20, GLYPHS - 1, ASCENT, DESCENT, 0, ASCENT, -DESCENT), u32(1, 0), u16(0, 0, 0, 0x20, 0)]),
    cmap: Buffer.concat([u16(0, 1, 3, 1), u32(12), segment]),
    glyf: Buffer.alloc(4),
    head: Buffer.concat([u32(0x10000, 0x10000, 0, 0x5f0f3cf5), u16(0, UNITS), Buffer.alloc(16), u16(0, 0, 0, 0, 0, 8, 2, 0, 0)]),
    hhea: Buffer.concat([u32(0x10000), u16(ASCENT, DESCENT, 0, ADVANCE), Buffer.alloc(22), u16(1)]),
    hmtx: Buffer.concat([u16(ADVANCE, 0), Buffer.alloc((GLYPHS - 1) * 2)]),
    loca: Buffer.alloc((GLYPHS + 1) * 2),
    maxp: Buffer.concat([u32(0x10000), u16(GLYPHS), Buffer.alloc(8), u16(1), Buffer.alloc(16)]),
    name: Buffer.concat([u16(0, 1, 18, 3, 1, 0x409, 1, family.length, 0), family]),
    post: Buffer.concat([u32(0x30000), Buffer.alloc(28)]),
  };
  const names = Object.keys(tables), directory = [];
  let offset = 12 + names.length * 16;
  for (const name of names) {
    const data = pad(tables[name]);
    directory.push(Buffer.from(name), u32(sum(data), offset, tables[name].length));
    offset += data.length;
  }
  return Buffer.concat([u32(0x10000), u16(names.length, 128, 3, names.length * 16 - 128), ...directory, ...names.map(name => pad(tables[name]))]);
}
