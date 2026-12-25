#!/usr/bin/env node
// 从 docs/brand/logo.png 生成 PWA 图标：普通、可蒙版、苹果触控图标。
// 仅用 Node 内置 zlib 解码与编码 PNG，不新增依赖。运行：node scripts/generate-icons.js
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(root, 'docs', 'brand', 'logo.png');
const OUT_DIR = path.join(root, 'public', 'art');
const PREVIEW = path.join(root, 'docs', 'screenshots', 'pwa-icon-preview.png');

// ---------- PNG 解码（RGBA8、非隔行） ----------
function decodePng(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) throw new Error('不是 PNG');
  let off = 8, width = 0, height = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off);
    const type = b.slice(off + 4, off + 8).toString('ascii');
    const data = b.slice(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('仅支持 8-bit');
      colorType = data[9];
      interlace = data[12];
      if (colorType !== 6) throw new Error('仅支持 RGBA');
      if (interlace !== 0) throw new Error('不支持隔行');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, bb, c) => {
    const p = a + bb - c, pa = Math.abs(p - a), pb = Math.abs(p - bb), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? bb : c;
  };
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const line = y * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[pos++];
      const left = x >= 4 ? out[line + x - 4] : 0;
      const up = y > 0 ? out[line - stride + x] : 0;
      const ul = y > 0 && x >= 4 ? out[line - stride + x - 4] : 0;
      let v;
      if (filter === 0) v = cur;
      else if (filter === 1) v = cur + left;
      else if (filter === 2) v = cur + up;
      else if (filter === 3) v = cur + ((left + up) >> 1);
      else v = cur + paeth(left, up, ul);
      out[line + x] = v & 0xff;
    }
  }
  return { width, height, data: out };
}

// ---------- 缩放（box sampling，面积平均） ----------
function resize(img, w, h) {
  const out = Buffer.alloc(w * h * 4);
  const sx = img.width / w, sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.min(img.height, Math.max(y0 + 1, Math.ceil((y + 1) * sy)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.min(img.width, Math.max(x0 + 1, Math.ceil((x + 1) * sx)));
      let r = 0, g = 0, bl = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++)
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          const al = img.data[i + 3] / 255;
          r += img.data[i] * al; g += img.data[i + 1] * al; bl += img.data[i + 2] * al; a += al; n++;
        }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(bl / a);
      }
      out[o + 3] = Math.round((a / n) * 255);
    }
  }
  return { width: w, height: h, data: out };
}

// 主体（不透明部分）距画布中心的最大归一化半径（单位：自身半宽）
function maxContentRadius(img) {
  const cx = img.width / 2, cy = img.height / 2;
  const half = Math.min(cx, cy);
  let maxR = 0;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++)
      if (img.data[(y * img.width + x) * 4 + 3] > 128) {
        const r = Math.hypot((x + 0.5 - cx) / half, (y + 0.5 - cy) / half);
        if (r > maxR) maxR = r;
      }
  return maxR;
}

// 不透明质量累计到 q 时的归一化半径（单位：自身半宽）
function qualityRadius(img, q) {
  const cx = img.width / 2, cy = img.height / 2, half = Math.min(cx, cy);
  const buckets = new Float64Array(210);
  let total = 0;
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const a = img.data[(y * img.width + x) * 4 + 3];
      if (a <= 26) continue;
      const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / half;
      buckets[Math.min(209, Math.round(r * 100))] += a / 255;
      total += a / 255;
    }
  let acc = 0;
  for (let i = 0; i < 210; i++) {
    acc += buckets[i];
    if (acc >= total * q) return i / 100;
  }
  return 2.1;
}

// ---------- 合成：墨绿渐变 + 鎏金圆环 + 主体 ----------
const GREEN_TOP = [16, 74, 54];   // #104a36
const GREEN_BOTTOM = [5, 33, 24]; // #052118
const GOLD = [212, 175, 94];      // #d4af5e

function compositeMaskable(size, logoScaled, ringScale = 0.44) {
  const out = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const inner = logoScaled.width;
  const off = Math.floor((size - inner) / 2);
  const ringR = size * ringScale, ringW = size * 0.014, aa = 1.25;
  for (let y = 0; y < size; y++) {
    const t = y / (size - 1);
    const gr = GREEN_TOP[0] + (GREEN_BOTTOM[0] - GREEN_TOP[0]) * t;
    const gg = GREEN_TOP[1] + (GREEN_BOTTOM[1] - GREEN_TOP[1]) * t;
    const gb = GREEN_TOP[2] + (GREEN_BOTTOM[2] - GREEN_TOP[2]) * t;
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      let r = gr, g = gg, b = gb;
      // 对角高光：左上稍亮，模拟釉面
      const sheen = 1 + 0.06 * (1 - (x + y) / (2 * size - 2));
      r *= sheen; g *= sheen; b *= sheen;
      // 鎏金圆环（在圆形裁切内完整可见）
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      const ringA = Math.max(0, Math.min((ringW / 2 + aa / 2 - Math.abs(d - ringR)) / aa, 1));
      if (ringA > 0) {
        r = r * (1 - ringA) + GOLD[0] * ringA;
        g = g * (1 - ringA) + GOLD[1] * ringA;
        b = b * (1 - ringA) + GOLD[2] * ringA;
      }
      // 贴主体（预乘 alpha 混合，居中，坐标取整防错位）
      const sx = x - off, sy = y - off;
      if (sx >= 0 && sy >= 0 && sx < inner && sy < inner) {
        const li = ((sy | 0) * inner + (sx | 0)) * 4;
        const la = logoScaled.data[li + 3] / 255;
        if (la > 0) {
          r = r * (1 - la) + logoScaled.data[li] * la;
          g = g * (1 - la) + logoScaled.data[li + 1] * la;
          b = b * (1 - la) + logoScaled.data[li + 2] * la;
        }
      }
      out[o] = Math.round(r); out[o + 1] = Math.round(g); out[o + 2] = Math.round(b); out[o + 3] = 255;
    }
  }
  return { width: size, height: size, data: out };
}

// ---------- PNG 编码（启发式 filter） ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(img) {
  const { width, height, data } = img;
  const stride = width * 4;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const line = y * stride, dst = y * (stride + 1);
    const candidates = [];
    for (let f = 0; f < 5; f++) {
      const buf = Buffer.alloc(stride);
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const cur = data[line + x];
        const left = x >= 4 ? data[line + x - 4] : 0;
        const up = y > 0 ? data[line - stride + x] : 0;
        const ul = y > 0 && x >= 4 ? data[line - stride + x - 4] : 0;
        let v;
        if (f === 0) v = cur;
        else if (f === 1) v = cur - left;
        else if (f === 2) v = cur - up;
        else if (f === 3) v = cur - ((left + up) >> 1);
        else {
          const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
          v = cur - (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
        }
        buf[x] = v & 0xff;
        const s = v > 127 ? v - 256 : v;
        sum += s < 0 ? -s : s;
      }
      candidates.push({ f, buf, sum });
    }
    candidates.sort((a, b) => a.sum - b.sum);
    raw[dst] = candidates[0].f;
    candidates[0].buf.copy(raw, dst + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 形状裁切预览（圆形 / 方形 / 圆角） ----------
function cropShape(img, shape) {
  const size = img.width, out = Buffer.from(img.data);
  const c = size / 2, rOuter = c;
  const radius = size * 0.2, aa = 1.25;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      let keep = 255;
      if (shape === 'circle') {
        const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
        keep = Math.max(0, Math.min((rOuter - d) / aa, 1)) * 255;
      } else if (shape === 'rounded') {
        const dx = Math.max(radius - (x + 0.5), (x + 0.5) - (size - radius), 0);
        const dy = Math.max(radius - (y + 0.5), (y + 0.5) - (size - radius), 0);
        const d = Math.hypot(dx, dy);
        keep = Math.max(0, Math.min((radius - d) / aa, 1)) * 255;
      }
      out[o + 3] = Math.min(out[o + 3], Math.round(keep));
    }
  return { width: size, height: size, data: out };
}

function stitchPreview(images, pad, bg) {
  const cell = Math.max(...images.map(i => i.width));
  const w = images.length * cell + (images.length + 1) * pad;
  const h = cell + 2 * pad;
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = bg[0]; out[i + 1] = bg[1]; out[i + 2] = bg[2]; out[i + 3] = 255;
  }
  images.forEach((img, k) => {
    const ox = pad + k * (cell + pad) + ((cell - img.width) >> 1);
    const oy = pad + ((cell - img.height) >> 1);
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++) {
        const si = (y * img.width + x) * 4;
        const a = img.data[si + 3] / 255;
        if (a <= 0) continue;
        const di = ((y + oy) * w + x + ox) * 4;
        out[di] = Math.round(out[di] * (1 - a) + img.data[si] * a);
        out[di + 1] = Math.round(out[di + 1] * (1 - a) + img.data[si + 1] * a);
        out[di + 2] = Math.round(out[di + 2] * (1 - a) + img.data[si + 2] * a);
      }
  });
  return { width: w, height: h, data: out };
}

// ---------- 主流程 ----------
const logo = decodePng(SRC);
console.log(`源图：${SRC} ${logo.width}x${logo.height} RGBA`);
const fsz = (f) => `${(fs.statSync(f).size / 1024).toFixed(0)} KB`;

// 居中贴到透明画布（普通图标：主体完整且四周留白）
function compositeTransparent(size, logoScaled) {
  const out = Buffer.alloc(size * size * 4);
  const inner = logoScaled.width, off = Math.floor((size - inner) / 2);
  for (let y = 0; y < inner; y++)
    for (let x = 0; x < inner; x++) {
      const si = (y * inner + x) * 4;
      const a = logoScaled.data[si + 3] / 255;
      if (a <= 0) continue;
      const di = ((y + off) * size + x + off) * 4;
      out[di] = logoScaled.data[si];
      out[di + 1] = logoScaled.data[si + 1];
      out[di + 2] = logoScaled.data[si + 2];
      out[di + 3] = logoScaled.data[si + 3];
    }
  return { width: size, height: size, data: out };
}

const jobs = [];
// 普通（any）图标：主体直径 72% 画布，对角主体完整且四周留白
for (const size of [192, 512]) {
  const inner = size * 0.72;
  const scaled = resize(logo, Math.round(inner), Math.round(inner));
  const maxR = maxContentRadius(scaled) * (inner / size);
  if (maxR >= 0.98) throw new Error(`any ${size} 主体最大半径 ${(maxR * 100).toFixed(1)}% 超出画布`);
  jobs.push({ name: `icon-${size}.png`, img: compositeTransparent(size, scaled), any: true });
}
// 可蒙版图标：主体直径 60% 画布，含描边全部落在鎏金圆环内，关键内容远在 40% 安全区内
for (const size of [192, 512]) {
  const inner = size * 0.6;
  const scaled = resize(logo, Math.round(inner), Math.round(inner));
  const maxR = maxContentRadius(scaled) * (inner / size);        // 相对画布半宽
  const q95 = qualityRadius(scaled, 0.95) * (inner / size);      // 95% 质量半径
  if (maxR >= 0.86) throw new Error(`maskable ${size} 主体最大半径 ${(maxR * 100).toFixed(1)}% 超出金环`);
  if (q95 > 0.8) throw new Error(`maskable ${size} 95% 质量半径 ${(q95 * 100).toFixed(1)}% 超出 40% 安全区`);
  jobs.push({ name: `icon-maskable-${size}.png`, img: compositeMaskable(size, scaled), maskable: true });
}
// 苹果触控图标：不透明背景，iOS 圆角裁切下主体与金环完整
{
  const size = 180, inner = size * 0.66;
  const scaled = resize(logo, Math.round(inner), Math.round(inner));
  const maxR = maxContentRadius(scaled) * (inner / size);
  if (maxR >= 0.82) throw new Error(`apple-touch 主体最大半径 ${(maxR * 100).toFixed(1)}% 会被系统圆角裁断`);
  jobs.push({ name: 'apple-touch-icon.png', img: compositeMaskable(size, scaled, 0.4), apple: true });
}

for (const j of jobs) {
  const file = path.join(OUT_DIR, j.name);
  const png = encodePng(j.img);
  fs.writeFileSync(file, png);
  const img = j.img, S = img.width;
  // 核对：边缘 alpha
  let edge = [];
  const at = (x, y) => img.data[(y * S + x) * 4 + 3];
  const sample = [];
  for (let i = 0; i < S; i += Math.max(1, S >> 4)) {
    sample.push(at(i, 0), at(i, S - 1), at(0, i), at(S - 1, i));
  }
  const maxEdge = Math.max(...sample);
  if (j.any) {
    if (maxEdge > 8) throw new Error(`${j.name} 边缘出现不透明像素 (${maxEdge})`);
    edge.push(`四边透明 ✓`);
  } else {
    const corners = [at(2, 2), at(S - 3, 2), at(2, S - 3), at(S - 3, S - 3)];
    if (Math.min(...corners) < 250 || maxEdge < 250) throw new Error(`${j.name} 背景不完整`);
    edge.push(`背景不透明 ✓`);
  }
  console.log(`✓ ${j.name} ${S}x${S} ${fsz(file)} ${edge.join(' ')}`);
}

// 三种形状裁切预览（取可蒙版 512）
const mask512 = jobs.find(j => j.name === 'icon-maskable-512.png').img;
const preview = stitchPreview(
  [cropShape(mask512, 'circle'), cropShape(mask512, 'rounded'), cropShape(mask512, 'square'), mask512],
  24, [24, 26, 25]
);
fs.writeFileSync(PREVIEW, encodePng(preview));
console.log(`✓ 形状预览 ${PREVIEW} ${preview.width}x${preview.height} ${fsz(PREVIEW)}（圆形 / 圆角 / 方形 / 原图）`);
console.log('全部图标生成完成。');
