/**
 * generate_print_bridge_icon.cjs
 * توليد أيقونة الطابعة الاحترافية (PNG 256x256 + Windows ICO متعدد المقاسات)
 */

const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const pngToIcoModule = require('png-to-ico');
const pngToIco = pngToIcoModule.default || pngToIcoModule;

const outDir = path.join(__dirname, '..', 'tools', 'print-bridge', 'assets');
fs.mkdirSync(outDir, { recursive: true });

const size = 256;
const png = new PNG({ width: size, height: size });

function setPixel(x, y, r, g, b, a = 255) {
  if (x < 0 || x >= size || y < 0 || y >= size) return;
  const idx = (y * size + x) * 4;
  if (a >= 255) {
    png.data[idx] = r;
    png.data[idx + 1] = g;
    png.data[idx + 2] = b;
    png.data[idx + 3] = 255;
  } else if (a > 0) {
    const alpha = a / 255;
    const inv = 1 - alpha;
    png.data[idx] = Math.round(r * alpha + png.data[idx] * inv);
    png.data[idx + 1] = Math.round(g * alpha + png.data[idx + 1] * inv);
    png.data[idx + 2] = Math.round(b * alpha + png.data[idx + 2] * inv);
    png.data[idx + 3] = Math.min(255, Math.round(a + png.data[idx + 3] * inv));
  }
}

function insideRoundedRect(px, py, x, y, w, h, radius) {
  if (px < x || px > x + w || py < y || py > y + h) return false;
  const rx = Math.max(x + radius, Math.min(px, x + w - radius));
  const ry = Math.max(y + radius, Math.min(py, y + h - radius));
  const dx = px - rx;
  const dy = py - ry;
  return dx * dx + dy * dy <= radius * radius;
}

// 1. الخلفية المتدرجة الدائرية/الرباعية (Sky Blue -> Emerald Teal)
const pad = 12;
const bgSize = size - pad * 2;
for (let y = 0; y < size; y++) {
  for (let x = 0; x < size; x++) {
    if (insideRoundedRect(x, y, pad, pad, bgSize, bgSize, 52)) {
      const t = ((x - pad) + (y - pad)) / (bgSize * 2);
      const r = Math.round(2 + (13 - 2) * t);
      const g = Math.round(132 + (148 - 132) * t);
      const b = Math.round(199 + (136 - 199) * t);
      setPixel(x, y, r, g, b, 255);
    } else {
      setPixel(x, y, 0, 0, 0, 0);
    }
  }
}

// 2. ورقة الإدخال العلوية (Top paper tray sheet)
for (let y = 44; y <= 92; y++) {
  for (let x = 76; x <= 180; x++) {
    if (insideRoundedRect(x, y, 76, 44, 104, 52, 10)) {
      setPixel(x, y, 224, 242, 254, 255);
    }
  }
}

// 3. جسم الطابعة الرئيسي (White Printer Body)
for (let y = 84; y <= 178; y++) {
  for (let x = 44; x <= 212; x++) {
    if (insideRoundedRect(x, y, 44, 84, 168, 94, 22)) {
      setPixel(x, y, 248, 250, 252, 255);
    }
  }
}

// 4. شق مخرج الورق الداكن داخل جسم الطابعة
for (let y = 136; y <= 162; y++) {
  for (let x = 66; x <= 190; x++) {
    if (insideRoundedRect(x, y, 66, 136, 124, 26, 7)) {
      setPixel(x, y, 15, 23, 42, 255);
    }
  }
}

// 5. لمبة حالة خضراء مضيئة على يمين الطابعة
for (let y = 98; y <= 120; y++) {
  for (let x = 176; x <= 198; x++) {
    const dx = x - 187;
    const dy = y - 109;
    if (dx * dx + dy * dy <= 81) {
      setPixel(x, y, 16, 185, 129, 255);
    }
  }
}

// 6. الفاتورة الخارجة من الطابعة (Receipt sheet emerging downwards)
for (let y = 148; y <= 216; y++) {
  for (let x = 76; x <= 180; x++) {
    if (insideRoundedRect(x, y, 76, 148, 104, 68, 8)) {
      setPixel(x, y, 255, 255, 255, 255);
    }
  }
}

// 7. سطور نصية على الفاتورة المطبوعة
for (const lineY of [164, 180, 196]) {
  const lineW = lineY === 196 ? 56 : 74;
  for (let y = lineY; y < lineY + 7; y++) {
    for (let x = 90; x < 90 + lineW; x++) {
      if (insideRoundedRect(x, y, 90, lineY, lineW, 7, 3)) {
        setPixel(x, y, 2, 132, 199, 255);
      }
    }
  }
}

const pngPath = path.join(outDir, 'printer-icon.png');
const icoPath = path.join(outDir, 'printer-icon.ico');

const pngBuffer = PNG.sync.write(png);
fs.writeFileSync(pngPath, pngBuffer);
console.log('✅ Generated printer PNG:', pngPath);

pngToIco(pngBuffer)
  .then((icoBuf) => {
    fs.writeFileSync(icoPath, icoBuf);
    console.log('✅ Generated printer ICO:', icoPath, `(${icoBuf.length} bytes)`);
  })
  .catch((err) => {
    console.error('❌ ICO generation failed:', err);
    process.exit(1);
  });
