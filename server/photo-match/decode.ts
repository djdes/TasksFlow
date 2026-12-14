/**
 * Фото → пиксели для отпечатка без новых npm-зависимостей.
 *
 * Заголовок (формат, размер, поворот из EXIF) читаем сами, раскодирует
 * resvg — он уже в зависимостях (им рисуются обложки ссылок): SVG с одной
 * картинкой <image href="data:…">, renderAsync работает в пуле потоков
 * libuv и не держит event loop.
 *
 * resvg 2.6 понимает JPEG, PNG и GIF (первый кадр). WebP, HEIC и прочее —
 * null: фото остаётся без отпечатка, выполнение задачи это не задевает.
 * Поворот EXIF resvg не применяет — его применяет hash.ts к миниатюре.
 */

export type ImageFormat = "jpeg" | "png" | "gif";

export type ImageInfo = {
  format: ImageFormat;
  width: number;
  height: number;
  /** EXIF Orientation 1–8; 1 — как хранится. */
  orientation: number;
};

export type DecodedImage = {
  /** RGBA, premultiplied alpha — как отдаёт resvg. */
  rgba: Uint8Array;
  width: number;
  height: number;
  orientation: number;
};

/** Меньше — это не снимок, а значок или мусор. */
export const MIN_SIDE = 64;
/**
 * Больше 16,7 Мп не раскодируем: resvg держит картинку в памяти целиком
 * (по 4 байта на точку). Телефон присылает фото уже сжатым до 1600 px,
 * Telegram — до 2560 px; оригинал 48–200 Мп файлом — редкость.
 */
export const MAX_PIXELS = 4096 * 4096;
/**
 * До какого размера уменьшает resvg. Фото из кабинета (1600 px) и из
 * Telegram (до 1280–2560 px) раскодируются без уменьшения, миниатюру
 * усредняет hash.ts: resvg уменьшает выборкой точек, без усреднения, и чем
 * сильнее уменьшение, тем больше пляшет отпечаток. Оригиналы 12 Мп
 * уменьшаются до 2048 — иначе одна картинка заняла бы 50 МБ памяти.
 */
export const RENDER_MAX_SIDE = 2048;

const MIME: Record<ImageFormat, string> = { jpeg: "image/jpeg", png: "image/png", gif: "image/gif" };

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Orientation из APP1 «Exif»: только IFD0, тег 0x0112. */
function exifOrientation(b: Uint8Array, start: number, end: number): number | null {
  if (end - start < 14) return null;
  const exif = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  for (let k = 0; k < exif.length; k++) if (b[start + k] !== exif[k]) return null;
  const tiff = start + 6;
  const le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  const be = b[tiff] === 0x4d && b[tiff + 1] === 0x4d;
  if (!le && !be) return null;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : u16be(b, o));
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : u32be(b, o));
  if (tiff + 8 > end || u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return null;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > end) break;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

function jpegInfo(b: Uint8Array): ImageInfo | null {
  let i = 2;
  let orientation = 1;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    let marker = b[i + 1];
    // Байты-заполнители 0xFF перед маркером.
    while (marker === 0xff && i + 2 < b.length) {
      i++;
      marker = b[i + 1];
    }
    i += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // Начались данные (SOS) или конец файла, а размера так и не было.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > b.length) return null;
    const len = u16be(b, i);
    if (len < 2 || i + len > b.length) return null;
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(b, i + 2, i + len) ?? 1;
    // SOF0…SOF15, кроме DHT (C4), JPG (C8) и DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (len < 7) return null;
      return { format: "jpeg", height: u16be(b, i + 3), width: u16be(b, i + 5), orientation };
    }
    i += len;
  }
  return null;
}

/** Формат, размер и поворот по первым байтам. null — не JPEG, PNG или GIF. */
export function sniffImage(buf: Uint8Array): ImageInfo | null {
  if (buf.length < 24) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return jpegInfo(buf);
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((v, k) => buf[k] === v)) {
    // Первый чанк — IHDR: длина, «IHDR», ширина, высота.
    if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) return null;
    return { format: "png", width: u32be(buf, 16), height: u32be(buf, 20), orientation: 1 };
  }
  // «GIF87a» / «GIF89a»: размер — little-endian сразу после подписи.
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { format: "gif", width: buf[6] | (buf[7] << 8), height: buf[8] | (buf[9] << 8), orientation: 1 };
  }
  return null;
}

/** Размер, до которого уменьшит resvg: длинная сторона не больше maxSide. */
export function renderSize(width: number, height: number, maxSide: number = RENDER_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Раскодировать снимок. null — формат не поддержан, картинка слишком
 * маленькая или огромная, файл битый (resvg тогда рисует пустоту).
 */
export async function decodeImage(buf: Buffer, opts: { maxSide?: number } = {}): Promise<DecodedImage | null> {
  const info = sniffImage(buf);
  if (!info) return null;
  if (info.width < MIN_SIDE || info.height < MIN_SIDE || info.width * info.height > MAX_PIXELS) return null;
  const size = renderSize(info.width, info.height, opts.maxSide);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">` +
    `<image width="${size.width}" height="${size.height}" preserveAspectRatio="none" href="data:${MIME[info.format]};base64,${buf.toString("base64")}"/>` +
    `</svg>`;
  const { renderAsync } = await import("@resvg/resvg-js");
  const image = await renderAsync(svg, { logLevel: "off", font: { loadSystemFonts: false } });
  if (image.width !== size.width || image.height !== size.height) return null;
  const rgba: Uint8Array = image.pixels;
  // Битый файл resvg рисует прозрачной пустотой; картинка, прозрачная больше
  // чем наполовину, — значок или скриншот с вырезом, а не фото работы.
  let opaque = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) opaque++;
  if (opaque * 2 < size.width * size.height) return null;
  return { rgba, width: size.width, height: size.height, orientation: info.orientation };
}
