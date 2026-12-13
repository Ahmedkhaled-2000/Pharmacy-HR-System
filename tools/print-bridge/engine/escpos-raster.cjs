/**
 * escpos-raster.cjs
 * محول صور BGRA إلى أوامر ESC/POS Raster الحرارية القياسية (GS v 0)
 * يدعم عرض 80mm (576px) و 58mm (384px)، وتقطيع الدفعات، وقص الورق، وفتح درج النقدية
 */

const ESC = 0x1b;
const GS = 0x1d;

/**
 * تحويل مصفوفة BGRA (من Electron NativeImage.toBitmap()) إلى بايتات ESC/POS جاهزة للطباعة الحرارية
 * @param {Buffer} bgraBuffer
 * @param {number} width
 * @param {number} height
 * @param {object} options
 * @returns {Buffer}
 */
function encodeBgraToEscPosRaster(bgraBuffer, width, height, options = {}) {
  const {
    targetWidthPx = width,
    threshold = 178,
    feedLinesAfter = 4,
    autoCut = true,
    openDrawer = false,
    maxSliceHeight = 512
  } = options;

  if (!bgraBuffer || width <= 0 || height <= 0) {
    throw new Error('صورة الإيصال فارغة أو غير صالحة للتحويل إلى ESC/POS');
  }

  const outWidth = Math.min(width, targetWidthPx);
  const bytesPerRow = Math.ceil(outWidth / 8);
  const chunks = [];

  // تهيئة الطابعة (ESC @)
  chunks.push(Buffer.from([ESC, 0x40]));

  // فتح درج النقدية إن كان مفعلاً (ESC p m t1 t2)
  if (openDrawer) {
    chunks.push(Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa]));
  }

  // قص آخر سطر فارغ زائد من الأسفل لتفادي هدر الورق
  let effectiveHeight = height;
  while (effectiveHeight > 20) {
    let rowHasDarkPixel = false;
    const y = effectiveHeight - 1;
    const rowOffset = y * width * 4;
    for (let x = 0; x < outWidth; x++) {
      const idx = rowOffset + x * 4;
      const b = bgraBuffer[idx];
      const g = bgraBuffer[idx + 1];
      const r = bgraBuffer[idx + 2];
      const a = bgraBuffer[idx + 3];
      const luma = a < 20 ? 255 : (0.299 * r + 0.587 * g + 0.114 * b);
      if (luma < threshold) {
        rowHasDarkPixel = true;
        break;
      }
    }
    if (rowHasDarkPixel) break;
    effectiveHeight -= 1;
  }

  // إرسال الصورة على شرائح آمنة حتى لا يمتلئ بافر الطابعات الاقتصادية
  for (let startY = 0; startY < effectiveHeight; startY += maxSliceHeight) {
    const sliceH = Math.min(maxSliceHeight, effectiveHeight - startY);
    const xL = bytesPerRow & 0xff;
    const xH = (bytesPerRow >> 8) & 0xff;
    const yL = sliceH & 0xff;
    const yH = (sliceH >> 8) & 0xff;

    // GS v 0 m xL xH yL yH (m=0 normal mode)
    const header = Buffer.from([GS, 0x76, 0x30, 0x00, xL, xH, yL, yH]);
    const raster = Buffer.alloc(bytesPerRow * sliceH, 0);

    for (let dy = 0; dy < sliceH; dy++) {
      const y = startY + dy;
      const srcRowOffset = y * width * 4;
      const dstRowOffset = dy * bytesPerRow;

      for (let x = 0; x < outWidth; x++) {
        const idx = srcRowOffset + x * 4;
        const b = bgraBuffer[idx];
        const g = bgraBuffer[idx + 1];
        const r = bgraBuffer[idx + 2];
        const a = bgraBuffer[idx + 3];
        const luma = a < 20 ? 255 : (0.299 * r + 0.587 * g + 0.114 * b);

        if (luma < threshold) {
          const byteIndex = dstRowOffset + (x >> 3);
          const bitMask = 0x80 >> (x & 7);
          raster[byteIndex] |= bitMask;
        }
      }
    }

    chunks.push(header, raster);
  }

  // تمرير الورق (ESC d n)
  const feed = Math.max(1, Math.min(12, Number(feedLinesAfter) || 4));
  chunks.push(Buffer.from([ESC, 0x64, feed]));

  // قص الورق التلقائي (GS V 66 0)
  if (autoCut) {
    chunks.push(Buffer.from([GS, 0x56, 0x42, 0x00]));
  }

  return Buffer.concat(chunks);
}

module.exports = {
  encodeBgraToEscPosRaster
};
