const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292];
const CHECK = [10, 16, 26, 18, 24, 16, 18, 22, 22];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];
const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  x => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0,
  (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0
];

function multiply(a, b) {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = product << 1 ^ (product >> 7) * 0x11d;
    product ^= (b >> bit & 1) * a;
  }
  return product;
}

function generator(degree) {
  const result = new Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) result[j] = multiply(result[j], root) ^ (result[j + 1] ?? 0);
    root = multiply(root, 2);
  }
  return result;
}

function checkBytes(data, divisor) {
  const rest = divisor.map(() => 0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    divisor.forEach((value, i) => rest[i] ^= multiply(value, factor));
  }
  return rest;
}

function remainder(value, divisor, bits) {
  let rest = value;
  for (let i = 0; i < bits; i++) rest = rest << 1 ^ (rest >> bits - 1) * divisor;
  return value << bits | rest;
}

function codewords(bytes, index) {
  const size = TOTAL[index] - CHECK[index] * BLOCKS[index];
  const bits = [..."0100", ...bytes.length.toString(2).padStart(8, "0"), ...[...bytes].flatMap(byte => [...byte.toString(2).padStart(8, "0")])];
  bits.push(..."0000".slice(0, size * 8 - bits.length));
  while (bits.length % 8) bits.push("0");
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < size; pad ^= 0xec ^ 0x11) data.push(pad);

  const divisor = generator(CHECK[index]);
  const short = BLOCKS[index] - TOTAL[index] % BLOCKS[index];
  const length = Math.floor(TOTAL[index] / BLOCKS[index]) - CHECK[index];
  const blocks = [];
  for (let i = 0, at = 0; i < BLOCKS[index]; i++) {
    const part = data.slice(at, at += length + (i < short ? 0 : 1));
    blocks.push({ part, check: checkBytes(part, divisor) });
  }
  const result = [];
  for (let i = 0; i <= length; i++) for (const { part } of blocks) if (i < part.length) result.push(part[i]);
  for (let i = 0; i < CHECK[index]; i++) for (const { check } of blocks) result.push(check[i]);
  return result;
}

function penalty(grid) {
  const size = grid.length;
  let score = 0;
  for (const lines of [grid, grid.map((row, y) => row.map((cell, x) => grid[x][y]))]) {
    for (const line of lines) {
      const text = line.map(Number).join("");
      for (const run of text.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
      score += 40 * (text.match(/(?=00001011101|10111010000)/g)?.length ?? 0);
    }
  }
  for (let y = 1; y < size; y++) for (let x = 1; x < size; x++) {
    if (grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x - 1]) score += 3;
  }
  const dark = grid.flat().filter(Boolean).length / size ** 2;
  return score + 10 * Math.floor(Math.abs(dark * 100 - 50) / 5);
}

export function encode(text) {
  const bytes = new TextEncoder().encode(text);
  const index = TOTAL.findIndex((total, i) => total - CHECK[i] * BLOCKS[i] >= bytes.length + 2);
  if (index < 0) throw new Error("This address is too long for a QR code");
  const version = index + 1;
  const size = 17 + version * 4;
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y][x] = !!dark;
    fixed[y][x] = true;
  };

  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) set(cx + dx, cy + dy, ![2, 4].includes(Math.max(Math.abs(dx), Math.abs(dy))));
  }
  const align = ALIGN[index];
  const far = align.at(-1);
  for (const cx of align) for (const cy of align) {
    if (cx === 6 && cy === 6 || cx === 6 && cy === far || cx === far && cy === 6) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  if (version >= 7) {
    const bits = remainder(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + i % 3;
      const b = Math.floor(i / 3);
      set(a, b, bits >> i & 1);
      set(b, a, bits >> i & 1);
    }
  }
  const format = mask => {
    const bits = remainder(mask, 0x537, 10) ^ 0x5412;
    const bit = i => bits >> i & 1;
    for (let i = 0; i < 6; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);

  const bits = codewords(bytes, index).flatMap(byte => [7, 6, 5, 4, 3, 2, 1, 0].map(i => byte >> i & 1));
  let at = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = (right + 1 & 2) === 0;
    for (let step = 0; step < size; step++) for (const x of [right, right - 1]) {
      const y = up ? size - 1 - step : step;
      if (!fixed[y][x]) grid[y][x] = !!bits[at++];
    }
  }

  let best;
  MASKS.forEach((mask, i) => {
    format(i);
    const masked = grid.map((row, y) => row.map((cell, x) => fixed[y][x] ? cell : cell !== mask(x, y)));
    const score = penalty(masked);
    if (!best || score < best.score) best = { score, masked };
  });
  return best.masked;
}

export function draw(canvas, text, scale = 8) {
  const grid = encode(text);
  canvas.width = canvas.height = (grid.length + 8) * scale;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  grid.forEach((row, y) => row.forEach((dark, x) => dark && context.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale)));
}
