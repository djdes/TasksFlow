/**
 * Защита от повторных фото: отпечаток снимка (server/photo-match/decode.ts,
 * hash.ts) и порог «то же фото».
 *
 * Снимки в tests/fixtures/photo-match — синтетические: сцены нарисованы
 * скриптом (Python + PIL), людей и настоящих фото там нет. 480 px, как после
 * кабинета: кадр «с рук» (сдвиг 1–6 %, наклон до 3°, зум ±8 %), подпись
 * времени в правом нижнем углу, JPEG q82.
 *   <сцена>-a.jpg          — первое фото;
 *   <сцена>-a-restamp.jpg  — тот же кадр с другой подписью времени;
 *   <сцена>-a-q60.jpg      — пережат в JPEG q60;
 *   <сцена>-a-half.jpg     — уменьшен вдвое;
 *   <сцена>-a-exif6.jpg    — хранится повёрнутым, EXIF Orientation 6;
 *   <сцена>-b.jpg          — другой день, другой кадр с рук;
 *   <сцена>-c.jpg          — другой день почти с того же места (сдвиг ≤ 1 %);
 *   showcase-a.webp        — WebP: resvg его не раскодирует, отпечатка нет.
 *
 * Как выбран порог MATCH_MAX_DISTANCE = 6 из 240 бит. Прогон на 1176
 * синтетических снимках: 8 сцен (витрина, холодильник, пол, стол, стена,
 * журнал, коробки на складе, выпечка), по 3 варианта, 4 дня съёмки.
 *   То же фото, 960 пар: повторная отправка 0–1, другая подпись 0, без
 *   подписи 0, PNG 1, JPEG q95 ≤ 2, q60 ≤ 9, уменьшение до 75 % ≤ 4 и
 *   до 50 % ≤ 6, EXIF-поворот ≤ 5, пересылка через Telegram (1280 px,
 *   без подписи) ≤ 4. Пропусков при пороге 4 — 7, при 5 — 2, при 6–8 — 1.
 *   Разные кадры, 840 пар: с рук в другой день ≥ 26, в тот же день ≥ 19,
 *   с того же места (сдвиг ≤ 1 %) ≥ 8 у голой стены и ≥ 14 у сцен с
 *   предметами, разные сцены ≥ 30. Ложных пометок при пороге 6 — 0,
 *   при 8 — 1.
 *   Телефон на штативе, а в сцене ничего не поменялось, — это и есть то же
 *   фото: такие пары совпадают (5 из 24 при пороге 6), и это верно.
 * Ложная пометка хуже пропуска: при 6 до ближайшего чужого кадра 2 бита
 * запаса, а находится 99,9 % повторов.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import { decodeImage, MIN_SIDE, renderSize, sniffImage } from "../server/photo-match/decode";
import {
  COMPARED_BITS,
  HASH_HEX_LENGTH,
  MATCH_MAX_DISTANCE,
  fingerprintOf,
  isFingerprintHash,
  isSamePhoto,
  orient,
  photoDistance,
} from "../server/photo-match/hash";

const FX = path.join(__dirname, "fixtures/photo-match");
const file = (name: string) => readFileSync(path.join(FX, name));

async function hashOf(buf: Buffer, label = "image"): Promise<string> {
  const img = await decodeImage(buf);
  expect(img, label).not.toBeNull();
  const fp = fingerprintOf(img!);
  expect(fp, label).not.toBeNull();
  return fp!.hash;
}
const hashOfFile = (name: string) => hashOf(file(name), name);

/** PNG из SVG — синтетический кадр без файлов. */
function png(svg: string): Buffer {
  return Buffer.from(new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng());
}

/**
 * Полки с разноцветными товарами; dx — сдвиг кадра в процентах ширины.
 * Фон — с переходом, как свет в помещении: у идеально ровной заливки
 * соседние клетки равны, и бит там решает случай, чего на фото не бывает.
 */
function shelfSvg(width: number, height: number, dx = 0): string {
  const shift = (dx / 100) * 400;
  const items: string[] = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 7; col++) {
      const hue = (row * 97 + col * 53) % 360;
      const h = 30 + ((row * 7 + col * 13) % 4) * 10;
      items.push(`<rect x="${20 + col * 54}" y="${90 + row * 95 - h}" width="40" height="${h}" fill="hsl(${hue},70%,${35 + ((col + row) % 3) * 15}%)"/>`);
    }
    items.push(`<rect x="0" y="${92 + row * 95}" width="400" height="8" fill="#5b4636"/>`);
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${shift} 0 400 300">` +
    `<defs><linearGradient id="light" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3efe6"/><stop offset="1" stop-color="#cfc6b6"/></linearGradient></defs>` +
    `<rect x="-100" y="0" width="600" height="300" fill="url(#light)"/>${items.join("")}</svg>`
  );
}

describe("sniffImage: формат, размер и поворот по заголовку", () => {
  it("JPEG — размер из SOF, поворот из EXIF", () => {
    expect(sniffImage(file("showcase-a.jpg"))).toEqual({ format: "jpeg", width: 480, height: 360, orientation: 1 });
    expect(sniffImage(file("showcase-a-exif6.jpg"))).toEqual({ format: "jpeg", width: 360, height: 480, orientation: 6 });
  });

  it("PNG и GIF — размер из заголовка", () => {
    expect(sniffImage(png(shelfSvg(320, 240)))).toEqual({ format: "png", width: 320, height: 240, orientation: 1 });
    const gif = Buffer.alloc(32);
    gif.write("GIF89a", 0, "ascii");
    gif.writeUInt16LE(640, 6);
    gif.writeUInt16LE(480, 8);
    expect(sniffImage(gif)).toEqual({ format: "gif", width: 640, height: 480, orientation: 1 });
  });

  it("WebP, мусор и обрывок — null", () => {
    expect(sniffImage(file("showcase-a.webp"))).toBeNull();
    expect(sniffImage(Buffer.from("not an image at all, just some text"))).toBeNull();
    expect(sniffImage(file("showcase-a.jpg").subarray(0, 20))).toBeNull();
  });

  it("большие снимки уменьшаются до 2048 по длинной стороне", () => {
    expect(renderSize(4000, 3000)).toEqual({ width: 2048, height: 1536 });
    expect(renderSize(1600, 1200)).toEqual({ width: 1600, height: 1200 });
  });
});

describe("decodeImage: пиксели через resvg", () => {
  it("JPEG раскодируется в RGBA своего размера, поворот — из EXIF", async () => {
    const img = await decodeImage(file("fridge-a.jpg"));
    expect(img).not.toBeNull();
    expect(img!.width).toBe(480);
    expect(img!.height).toBe(360);
    expect(img!.rgba.length).toBe(480 * 360 * 4);
    expect((await decodeImage(file("fridge-a-exif6.jpg")))?.orientation).toBe(6);
  });

  it("PNG раскодируется", async () => {
    const img = await decodeImage(png(shelfSvg(400, 300)));
    expect(img).toMatchObject({ width: 400, height: 300, orientation: 1 });
  });

  it("то, что не раскодировать, — null без исключения", async () => {
    // WebP (resvg его не понимает), битый JPEG, мусор, значок меньше MIN_SIDE.
    expect(await decodeImage(file("showcase-a.webp"))).toBeNull();
    const broken = Buffer.from(file("showcase-a.jpg"));
    broken.fill(0x55, 700);
    expect(await decodeImage(broken)).toBeNull();
    expect(await decodeImage(Buffer.from("plain text, definitely not a photo"))).toBeNull();
    expect(await decodeImage(png(shelfSvg(MIN_SIDE - 16, MIN_SIDE - 16)))).toBeNull();
  });
});

describe("отпечаток и порог на снимках-образцах", () => {
  for (const scene of ["showcase", "fridge"]) {
    it(`${scene}: тот же кадр совпадает, переснятый в другой день — нет`, async () => {
      const a = await hashOfFile(`${scene}-a.jpg`);
      expect(isFingerprintHash(a)).toBe(true);
      expect(a).toHaveLength(HASH_HEX_LENGTH);
      // Тот же файл ещё раз.
      expect(photoDistance(a, await hashOfFile(`${scene}-a.jpg`))).toBe(0);
      // Тот же кадр: другая подпись, пережатие, уменьшение, поворот по EXIF.
      for (const variant of ["restamp", "q60", "half", "exif6"]) {
        const d = photoDistance(a, await hashOfFile(`${scene}-a-${variant}.jpg`));
        expect(d, `${scene}-a-${variant}`).toBeLessThanOrEqual(MATCH_MAX_DISTANCE);
        expect(isSamePhoto(d)).toBe(true);
      }
      // Другой день: и с рук, и почти с того же места — далеко за порогом.
      for (const other of ["b", "c"]) {
        const d = photoDistance(a, await hashOfFile(`${scene}-${other}.jpg`));
        expect(d, `${scene}-${other}`).toBeGreaterThan(MATCH_MAX_DISTANCE * 4);
        expect(isSamePhoto(d)).toBe(false);
      }
    });
  }

  it("разные сцены не совпадают", async () => {
    const d = photoDistance(await hashOfFile("showcase-a.jpg"), await hashOfFile("fridge-a.jpg"));
    expect(d).toBeGreaterThan(MATCH_MAX_DISTANCE * 4);
  });

  it("синтетический кадр: уменьшенный совпадает, сдвинутый на 8 % — нет", async () => {
    const full = await hashOf(png(shelfSvg(800, 600)), "800");
    expect(photoDistance(full, await hashOf(png(shelfSvg(400, 300)), "400"))).toBeLessThanOrEqual(MATCH_MAX_DISTANCE);
    expect(photoDistance(full, await hashOf(png(shelfSvg(800, 600, 8)), "shift"))).toBeGreaterThan(MATCH_MAX_DISTANCE);
  });

  it("почти однотонный кадр (закрытый объектив, белый лист) не отпечатывается", async () => {
    const flat = png(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#7a7a7a"/></svg>`);
    const img = await decodeImage(flat);
    expect(img).not.toBeNull();
    expect(fingerprintOf(img!)).toBeNull();
  });
});

describe("photoDistance", () => {
  const zero = "0".repeat(HASH_HEX_LENGTH);
  const ones = "f".repeat(HASH_HEX_LENGTH);

  it("сравнивает 240 бит: угол с подписью времени не в счёт", () => {
    expect(COMPARED_BITS).toBe(240);
    expect(photoDistance(zero, ones)).toBe(240);
    // Цифры 58, 59, 62, 63 — угол с подписью: их отличие не считается.
    const stamp = zero.split("");
    for (const i of [58, 59, 62, 63]) stamp[i] = "f";
    expect(photoDistance(zero, stamp.join(""))).toBe(0);
    const other = zero.split("");
    other[0] = "f";
    expect(photoDistance(zero, other.join(""))).toBe(4);
  });

  it("неверная строка не совпадает ни с чем", () => {
    expect(photoDistance(zero, "xyz")).toBe(Infinity);
    expect(photoDistance("", zero)).toBe(Infinity);
    expect(isSamePhoto(Infinity)).toBe(false);
  });
});

describe("orient: миниатюра поворачивается как на экране телефона", () => {
  // 3 × 2:  0 1 2
  //         3 4 5
  const src = Float64Array.from([0, 1, 2, 3, 4, 5]);
  it("6 — поворот на 90° по часовой", () => {
    expect(Array.from(orient(src, 3, 2, 6))).toEqual([3, 0, 4, 1, 5, 2]);
  });
  it("3 — на 180°, 2 — зеркало", () => {
    expect(Array.from(orient(src, 3, 2, 3))).toEqual([5, 4, 3, 2, 1, 0]);
    expect(Array.from(orient(src, 3, 2, 2))).toEqual([2, 1, 0, 5, 4, 3]);
  });
  it("8 — на 90° против часовой; 1 и мусор — как есть", () => {
    expect(Array.from(orient(src, 3, 2, 8))).toEqual([2, 5, 1, 4, 0, 3]);
    expect(orient(src, 3, 2, 1)).toBe(src);
    expect(orient(src, 3, 2, 0)).toBe(src);
  });
});
