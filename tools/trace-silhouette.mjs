// Convert the generated alpha mask to a repo-native SVG outline, without tracing image detail.
import { readFile, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
const png = await readFile(new URL("../artwork/warrior-silhouette.png", import.meta.url));
let width, height, depth, type, interlace;
const chunks = [];
for (let p = 8; p < png.length;) {
  const length = png.readUInt32BE(p), kind = png.toString("ascii", p + 4, p + 8), data = png.subarray(p + 8, p + 8 + length);
  if (kind === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
  if (kind === "IDAT") chunks.push(data);
  p += length + 12;
}
if (depth !== 8 || type !== 6 || interlace) throw new Error("Expected non-interlaced RGBA8 mask");
const raw = inflateSync(Buffer.concat(chunks)), stride = width * 4, pixels = Buffer.alloc(height * stride);
const paeth = (a, b, c) => { const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c); return x <= y && x <= z ? a : y <= z ? b : c; };
for (let y = 0; y < height; y++) {
  const filter = raw[y * (stride + 1)];
  if (filter > 4) throw new Error("Unknown PNG filter");
  for (let x = 0; x < stride; x++) {
    const a = x >= 4 ? pixels[y * stride + x - 4] : 0, b = y ? pixels[(y - 1) * stride + x] : 0, c = y && x >= 4 ? pixels[(y - 1) * stride + x - 4] : 0;
    pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter]) & 255;
  }
}
const opaque = (x, y) => x >= 0 && y >= 0 && x < width && y < height && pixels[(y * width + x) * 4 + 3] >= 128;
const edges = new Map(), key = (x, y) => y * (width + 1) + x;
const edge = (x, y, xx, yy) => { const from = key(x, y); if (!edges.has(from)) edges.set(from, []); edges.get(from).push(key(xx, yy)); };
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (opaque(x, y)) {
  if (!opaque(x, y - 1)) edge(x, y, x + 1, y);
  if (!opaque(x + 1, y)) edge(x + 1, y, x + 1, y + 1);
  if (!opaque(x, y + 1)) edge(x + 1, y + 1, x, y + 1);
  if (!opaque(x - 1, y)) edge(x, y + 1, x, y);
}
const point = id => [id % (width + 1), Math.floor(id / (width + 1))];
function simplify(points, tolerance = 1.5) {
  if (points.length <= 2) return points;
  const a = points[0], b = points.at(-1), dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  let furthest = 0, distance = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0;
    const d = (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2;
    if (d > distance) { distance = d; furthest = i; }
  }
  return distance > tolerance ** 2 ? [...simplify(points.slice(0, furthest + 1), tolerance).slice(0, -1), ...simplify(points.slice(furthest), tolerance)] : [a, b];
}
const loops = [];
while (edges.size) {
  const start = edges.keys().next().value, contour = [];
  let id = start;
  do {
    contour.push(point(id));
    const next = edges.get(id); if (!next) throw new Error("Open contour");
    const to = next.pop(); if (!next.length) edges.delete(id); id = to;
  } while (id !== start);
  const area = Math.abs(contour.reduce((sum, p, i) => { const q = contour[(i + 1) % contour.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
  if (area > 160) { const mid = Math.floor(contour.length / 2); loops.push([...simplify(contour.slice(0, mid + 1)).slice(0, -1), ...simplify([...contour.slice(mid), contour[0]]).slice(0, -1)]); }
}
const outline = loops.map(points => "M" + points.map(p => p.join(" ")).join("L") + "Z").join("");
await writeFile(new URL("../artwork/outline.json", import.meta.url), JSON.stringify({ width, height, outline }) + "\n");
console.log(JSON.stringify({ width, height, loops: loops.length, points: loops.reduce((n, l) => n + l.length, 0) }));
