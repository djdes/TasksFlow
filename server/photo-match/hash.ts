/**
 * Перцептивный отпечаток фото — чистые функции, без ввода-вывода.
 *
 * Снимок → серая миниатюра 17 × 16 усреднением по площади (пережатие JPEG и
 * уменьшение её почти не меняют) → поворот по EXIF → dHash 16 × 16 = 256 бит:
 * бит — светлее ли клетка соседа справа.
 *
 * Сравнение — расстояние Хэмминга без угла с подписью времени: кабинет
 * рисует её внизу справа (client/src/lib/photo-prep.ts), и одно и то же фото,
 * присланное повторно, приходит с другой подписью. Остаётся 240 бит.
 *
 * Порог (MATCH_MAX_DISTANCE) подобран на синтетических снимках — витрины,
 * холодильники, пол, стены, журнал, склад; разбор — в tests/photo-match-hash.test.ts.
 */
import type { DecodedImage } from "./decode";

export const HASH_SIDE = 16;
/** 256 бит → 64 hex-символа. */
export const HASH_HEX_LENGTH = (HASH_SIDE * HASH_SIDE) / 4;

/**
 * Угол с подписью времени: строки 14–15, столбцы 8–15. В hex это 3-я и 4-я
 * цифры строк 14 и 15 (в строке 16 бит = 4 цифры, старший бит первым).
 */
const STAMP_HEX = new Set([14 * 4 + 2, 14 * 4 + 3, 15 * 4 + 2, 15 * 4 + 3]);
export const COMPARED_BITS = HASH_SIDE * HASH_SIDE - STAMP_HEX.size * 4;

/**
 * Не больше стольких различающихся бит из 240 — «то же фото».
 * Повторная отправка, пережатие JPEG (q60–95), уменьшение вдвое, другая
 * подпись времени, поворот по EXIF, пересылка через Telegram дают 0–9
 * (959 из 960 — не больше 6); другой кадр той же сцены с рук — от 19,
 * почти с того же места (сдвиг ≤ 1 %) — от 14, у голой стены — от 8.
 * Ложная пометка хуже пропуска, поэтому порог ниже середины: 6.
 */
export const MATCH_MAX_DISTANCE = 6;

/**
 * Сколько бит из 240 должны держаться уверенно (соседние клетки отличаются
 * хотя бы на 2 уровня яркости из 255). Меньше — почти однотонный кадр
 * (закрытый объектив, белый лист, тёмная подсобка): его биты решает шум
 * и виньетка, и два разных таких снимка совпали бы. Такие не отпечатываем.
 */
export const MIN_DETAIL_BITS = 24;
const DETAIL_STEP = 2;

/**
 * Как точки 0…size−1 ложатся в bins клеток с дробными границами
 * k · size / bins: точка x отдаёт долю weight[x] клетке bin[x], остаток —
 * следующей. Точные границы симметричны: у снимка, повёрнутого по EXIF,
 * клетки те же, что у прямого, а не сдвинутые на точку.
 */
function splitBins(size: number, bins: number): { bin: Int32Array; weight: Float64Array } {
  const bin = new Int32Array(size);
  const weight = new Float64Array(size);
  for (let x = 0; x < size; x++) {
    const start = (x * bins) / size;
    const end = ((x + 1) * bins) / size;
    const b = Math.min(bins - 1, Math.floor(start));
    bin[x] = b;
    weight[x] = end <= b + 1 || b === bins - 1 ? 1 : (b + 1 - start) / (end - start);
  }
  return { bin, weight };
}

/**
 * Серая миниатюра cols × rows по яркости (0.299 R + 0.587 G + 0.114 B),
 * прозрачное — на белом фоне. Каждая клетка — среднее всех точек под ней
 * (точка на границе делится между клетками по площади).
 * Поворот EXIF применяется к миниатюре; при orientation 5–8 стороны
 * меняются местами, поэтому до поворота cols и rows берутся наоборот.
 */
export function grayThumb(img: DecodedImage, cols: number, rows: number): Float64Array {
  const swap = img.orientation >= 5 && img.orientation <= 8;
  const tc = swap ? rows : cols;
  const tr = swap ? cols : rows;
  const { rgba, width, height } = img;
  const xs = splitBins(width, tc);
  const ys = splitBins(height, tr);
  const sum = new Float64Array(tc * tr);
  const line = new Float64Array(tc + 1);
  for (let y = 0; y < height; y++) {
    line.fill(0);
    let p = y * width * 4;
    for (let x = 0; x < width; x++, p += 4) {
      // premultiplied alpha: цвет поверх белого = c + (255 − a).
      const lum = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2] + (255 - rgba[p + 3]);
      const w = xs.weight[x];
      line[xs.bin[x]] += lum * w;
      line[xs.bin[x] + 1] += lum * (1 - w);
    }
    const by = ys.bin[y];
    const wy = ys.weight[y];
    for (let c = 0; c < tc; c++) {
      sum[by * tc + c] += line[c] * wy;
      if (wy < 1) sum[(by + 1) * tc + c] += line[c] * (1 - wy);
    }
  }
  const area = (width / tc) * (height / tr);
  const thumb = new Float64Array(tc * tr);
  for (let k = 0; k < thumb.length; k++) thumb[k] = sum[k] / area;
  return orient(thumb, tc, tr, img.orientation);
}

/** Повернуть миниатюру w × h так, как снимок показывает телефон (EXIF 1–8). */
export function orient(src: Float64Array, w: number, h: number, orientation: number): Float64Array {
  if (!(orientation >= 2 && orientation <= 8)) return src;
  const swap = orientation >= 5;
  const dw = swap ? h : w;
  const dh = swap ? w : h;
  const out = new Float64Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sx: number;
      let sy: number;
      switch (orientation) {
        case 2: sx = w - 1 - x; sy = y; break;
        case 3: sx = w - 1 - x; sy = h - 1 - y; break;
        case 4: sx = x; sy = h - 1 - y; break;
        case 5: sx = y; sy = x; break;
        case 6: sx = y; sy = h - 1 - x; break;
        case 7: sx = w - 1 - y; sy = h - 1 - x; break;
        default: sx = w - 1 - y; sy = x; break; // 8
      }
      out[y * dw + x] = src[sy * w + sx];
    }
  }
  return out;
}

export type Fingerprint = {
  /** 64 hex-символа, 256 бит. */
  hash: string;
  /** Сколько сравниваемых бит держатся уверенно (≥ MIN_DETAIL_BITS). */
  detail: number;
};

/** dHash миниатюры 17 × 16 и число уверенных бит вне угла с подписью. */
export function dHash(thumb: Float64Array): Fingerprint {
  const n = HASH_SIDE;
  const w = n + 1;
  let hash = "";
  let detail = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x += 4) {
      let nibble = 0;
      for (let b = 0; b < 4; b++) {
        const left = thumb[y * w + x + b];
        const right = thumb[y * w + x + b + 1];
        nibble = (nibble << 1) | (left < right ? 1 : 0);
        if (!STAMP_HEX.has(y * 4 + x / 4) && Math.abs(right - left) >= DETAIL_STEP) detail++;
      }
      hash += nibble.toString(16);
    }
  }
  return { hash, detail };
}

/** Отпечаток раскодированного снимка; null — кадр почти однотонный. */
export function fingerprintOf(img: DecodedImage): Fingerprint | null {
  const fp = dHash(grayThumb(img, HASH_SIDE + 1, HASH_SIDE));
  return fp.detail >= MIN_DETAIL_BITS ? fp : null;
}

const POPCOUNT = Array.from({ length: 16 }, (_, v) => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1));
const HEX = /^[0-9a-f]+$/;

export const isFingerprintHash = (s: unknown): s is string =>
  typeof s === "string" && s.length === HASH_HEX_LENGTH && HEX.test(s);

/**
 * Сколько из 240 сравниваемых бит различаются (угол с подписью не в счёт).
 * Неверная строка — Infinity: такое не совпадает ни с чем.
 */
export function photoDistance(a: string, b: string): number {
  if (!isFingerprintHash(a) || !isFingerprintHash(b)) return Infinity;
  let d = 0;
  for (let i = 0; i < HASH_HEX_LENGTH; i++) {
    if (STAMP_HEX.has(i)) continue;
    d += POPCOUNT[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  }
  return d;
}

export const isSamePhoto = (distance: number) => distance <= MATCH_MAX_DISTANCE;
