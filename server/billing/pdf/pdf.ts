import { deflateSync } from "node:zlib";
import { subsetTrueType, type TrueTypeFont } from "./ttf";

/**
 * Маленький генератор PDF для счетов, УПД (server/billing/documents.ts) и
 * коммерческого предложения (server/proposal): страницы A4, текст вшитыми
 * TrueType-шрифтами (обычный и, если передан, жирный), линии, прямоугольники
 * (и скруглённые), круги и ломаные.
 *
 * Кириллица: шрифт вшивается подмножеством (только глифы документа,
 * FontFile2, сжатый) как CIDFontType2 с кодировкой Identity-H — в тексте идут номера глифов, а таблица
 * ToUnicode возвращает их в символы, поэтому текст документа ищется и
 * копируется. Координаты — миллиметры от левого верхнего угла листа,
 * y текста — базовая линия.
 *
 * Только сплошные цвета: ни прозрачности, ни мягких масок (/SMask) — iPhone
 * рисует их серыми плашками поверх текста.
 */
const PT_PER_MM = 72 / 25.4;
const A4 = { w: 210, h: 297 };
/** Кривая Безье, которая рисует четверть окружности. */
const KAPPA = 0.5523;

export type Align = "left" | "center" | "right";

/** Серый 0 (чёрный) … 1 (белый) или цвет «#rrggbb». */
export type Color = number | string;

/** Кусок строки своим начертанием: «обычное **жирное**» → два куска. */
export type RichRun = { text: string; bold?: boolean };

type Page = { ops: string[] };

/** Шрифт документа: F1 — обычный, F2 — жирный; глиф → символ для /W и ToUnicode. */
type FontEntry = { key: "F1" | "F2"; font: TrueTypeFont; used: Map<number, number> };

const num = (v: number) => {
  const s = v.toFixed(3);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

/** Оператор цвета: серый — g/G, «#rrggbb» — rg/RG. */
function colorOp(color: Color, stroke: boolean): string {
  if (typeof color === "number") return `${num(color)} ${stroke ? "G" : "g"}`;
  const hex = /^#?([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) throw new Error(`Цвет PDF — «#rrggbb» или серый 0…1: ${color}`);
  const rgb = [0, 2, 4].map((i) => num(parseInt(hex.slice(i, i + 2), 16) / 255));
  return `${rgb.join(" ")} ${stroke ? "RG" : "rg"}`;
}

export class PdfDocument {
  readonly pageW: number;
  readonly pageH: number;
  private readonly pages: Page[] = [];
  private page!: Page;
  private size = 10;
  private readonly fonts: FontEntry[];
  private readonly title: string | null;

  constructor(
    font: TrueTypeFont,
    options: { orientation?: "portrait" | "landscape"; title?: string; bold?: TrueTypeFont } = {},
  ) {
    const landscape = options.orientation === "landscape";
    this.pageW = landscape ? A4.h : A4.w;
    this.pageH = landscape ? A4.w : A4.h;
    this.title = options.title ?? null;
    this.fonts = [{ key: "F1", font, used: new Map() }];
    if (options.bold) this.fonts.push({ key: "F2", font: options.bold, used: new Map() });
    this.addPage();
  }

  get pageCount(): number {
    return this.pages.length;
  }

  addPage(): void {
    this.page = { ops: [] };
    this.pages.push(this.page);
  }

  /** Вернуться к уже начатой странице (0 — первая): например, дописать колонтитулы. */
  setPage(index: number): void {
    const page = this.pages[index];
    if (!page) throw new Error(`Нет страницы ${index + 1}`);
    this.page = page;
  }

  setFontSize(pt: number): this {
    this.size = pt;
    return this;
  }

  /** Серый 0 (чёрный) … 1 (белый): документы печатают на ч/б принтерах. */
  setFillGray(gray: number): this {
    this.page.ops.push(`${num(gray)} g`);
    return this;
  }

  setStrokeGray(gray: number): this {
    this.page.ops.push(`${num(gray)} G`);
    return this;
  }

  /** Цвет заливки и текста: серый или «#rrggbb». */
  setFillColor(color: Color): this {
    this.page.ops.push(colorOp(color, false));
    return this;
  }

  setStrokeColor(color: Color): this {
    this.page.ops.push(colorOp(color, true));
    return this;
  }

  setLineWidth(mm: number): this {
    this.page.ops.push(`${num(mm * PT_PER_MM)} w`);
    return this;
  }

  setDash(on: boolean): this {
    this.page.ops.push(on ? "[2 2] 0 d" : "[] 0 d");
    return this;
  }

  /** Жирный — если его передали в конструктор; иначе обычный. */
  private entry(bold: boolean | undefined): FontEntry {
    return (bold && this.fonts[1]) || this.fonts[0];
  }

  private glyphs(text: string, entry: FontEntry): number[] {
    const out: number[] = [];
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      // Нет глифа (редкий символ) — пробел, а не пустой квадрат .notdef; в
      // ToUnicode пробел остаётся пробелом.
      const real = entry.font.glyph(cp);
      const gid = real || entry.font.glyph(0x20);
      out.push(gid);
      if (!entry.used.has(gid)) entry.used.set(gid, real ? cp : 0x20);
    }
    return out;
  }

  /** Ширина строки в мм при текущем (или заданном) кегле. */
  textWidth(text: string, size = this.size, bold = false): number {
    const { font } = this.entry(bold);
    let units = 0;
    for (const ch of text) units += font.advance(font.glyph(ch.codePointAt(0)!) || font.glyph(0x20));
    return ((units / font.unitsPerEm) * size) / PT_PER_MM;
  }

  /** Высота строки в мм для кегля. */
  lineHeight(size = this.size): number {
    return (size * 1.18) / PT_PER_MM;
  }

  /** Перенос по словам в ширину; длинное слово режется по символам. */
  wrap(text: string, width: number, size = this.size, bold = false): string[] {
    const lines: string[] = [];
    for (const paragraph of String(text).split("\n")) {
      let line = "";
      for (const word of paragraph.split(/ +/)) {
        const candidate = line ? `${line} ${word}` : word;
        if (this.textWidth(candidate, size, bold) <= width) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        if (this.textWidth(word, size, bold) <= width) {
          line = word;
          continue;
        }
        let part = "";
        for (const ch of word) {
          if (this.textWidth(part + ch, size, bold) > width && part) {
            lines.push(part);
            part = ch;
          } else part += ch;
        }
        line = part;
      }
      lines.push(line);
    }
    return lines;
  }

  text(text: string, x: number, y: number, options: { align?: Align; size?: number; bold?: boolean; color?: Color } = {}): this {
    const size = options.size ?? this.size;
    if (!text) return this;
    const entry = this.entry(options.bold);
    const width = this.textWidth(text, size, options.bold);
    const left = options.align === "right" ? x - width : options.align === "center" ? x - width / 2 : x;
    const hex = this.glyphs(text, entry)
      .map((g) => g.toString(16).padStart(4, "0"))
      .join("");
    const show = `BT /${entry.key} ${num(size)} Tf ${num(left * PT_PER_MM)} ${num((this.pageH - y) * PT_PER_MM)} Td <${hex}> Tj ET`;
    // Свой цвет — только для этой строки: q/Q возвращают прежний.
    if (options.color !== undefined) this.page.ops.push("q", colorOp(options.color, false), show, "Q");
    else this.page.ops.push(show);
    return this;
  }

  /** Несколько строк подряд; возвращает y под последней. leading — межстрочный интервал, доля кегля. */
  lines(
    lines: string[],
    x: number,
    y: number,
    options: { align?: Align; size?: number; bold?: boolean; color?: Color; leading?: number } = {},
  ): number {
    const size = options.size ?? this.size;
    const step = options.leading ? (size * options.leading) / PT_PER_MM : this.lineHeight(size);
    let at = y;
    for (const line of lines) {
      this.text(line, x, at, { ...options, size });
      at += step;
    }
    return at;
  }

  /**
   * Перенос текста из кусков разного начертания. Слова не рвутся на стыке
   * кусков («**фото**.» — одно слово), неразрывный пробел — не место
   * переноса, «\n» — новая строка. Слово длиннее строки режется по символам.
   */
  wrapRich(runs: readonly RichRun[], width: number, size = this.size): RichRun[][] {
    type Word = RichRun[];
    const paragraphs: Word[][] = [[]];
    let word: Word = [];
    const flush = () => {
      if (word.length) paragraphs[paragraphs.length - 1].push(word);
      word = [];
    };
    for (const run of runs) {
      const bold = !!run.bold;
      for (const piece of run.text.split(/( +|\n)/)) {
        if (!piece) continue;
        if (piece === "\n") {
          flush();
          paragraphs.push([]);
        } else if (/^ +$/.test(piece)) flush();
        else {
          const last = word[word.length - 1];
          if (last && !!last.bold === bold) last.text += piece;
          else word.push({ text: piece, bold });
        }
      }
    }
    flush();

    const widthOf = (w: Word) => w.reduce((sum, r) => sum + this.textWidth(r.text, size, r.bold), 0);
    /** Слово шире строки — кусками по символам, начертание сохраняется. */
    const split = (w: Word): Word[] => {
      const out: Word[] = [];
      let cur: Word = [];
      let curW = 0;
      for (const r of w) {
        for (const ch of r.text) {
          const chW = this.textWidth(ch, size, r.bold);
          if (curW + chW > width && cur.length) {
            out.push(cur);
            cur = [];
            curW = 0;
          }
          const last = cur[cur.length - 1];
          if (last && !!last.bold === !!r.bold) last.text += ch;
          else cur.push({ text: ch, bold: r.bold });
          curW += chW;
        }
      }
      if (cur.length) out.push(cur);
      return out;
    };

    const lines: RichRun[][] = [];
    for (const words of paragraphs) {
      let line: RichRun[] = [];
      let lineW = 0;
      const push = (w: Word) => {
        // Пробел между словами — начертанием конца предыдущего слова: так его и нарисуем.
        if (line.length) {
          const last = line[line.length - 1];
          last.text += " ";
          lineW += this.textWidth(" ", size, last.bold);
        }
        for (const r of w) {
          const last = line[line.length - 1];
          if (last && !!last.bold === !!r.bold) last.text += r.text;
          else line.push({ text: r.text, bold: r.bold });
        }
        lineW += widthOf(w);
      };
      for (const w of words) {
        const pieces = widthOf(w) > width ? split(w) : [w];
        for (const piece of pieces) {
          const space = line.length ? this.textWidth(" ", size, line[line.length - 1].bold) : 0;
          if (line.length && lineW + space + widthOf(piece) > width) {
            lines.push(line);
            line = [];
            lineW = 0;
          }
          push(piece.map((r) => ({ ...r })));
        }
      }
      lines.push(line);
    }
    return lines;
  }

  /** Ширина строки из кусков. */
  richWidth(line: readonly RichRun[], size = this.size): number {
    return line.reduce((sum, r) => sum + this.textWidth(r.text, size, r.bold), 0);
  }

  /** Строка из кусков: жирное — жирным шрифтом и своим цветом (boldColor), если он задан. */
  textRich(line: readonly RichRun[], x: number, y: number, options: { size?: number; color?: Color; boldColor?: Color } = {}): this {
    const size = options.size ?? this.size;
    let at = x;
    for (const run of line) {
      const color = run.bold ? options.boldColor ?? options.color : options.color;
      this.text(run.text, at, y, { size, bold: run.bold, color });
      at += this.textWidth(run.text, size, run.bold);
    }
    return this;
  }

  line(x1: number, y1: number, x2: number, y2: number): this {
    this.page.ops.push(
      `${num(x1 * PT_PER_MM)} ${num((this.pageH - y1) * PT_PER_MM)} m ${num(x2 * PT_PER_MM)} ${num((this.pageH - y2) * PT_PER_MM)} l S`,
    );
    return this;
  }

  /** Прямоугольник от левого верхнего угла: контур, заливка (серым или цветом) или оба. */
  rect(x: number, y: number, w: number, h: number, options: { fill?: Color; stroke?: boolean } = {}): this {
    const stroke = options.stroke ?? options.fill === undefined;
    const box = `${num(x * PT_PER_MM)} ${num((this.pageH - y - h) * PT_PER_MM)} ${num(w * PT_PER_MM)} ${num(h * PT_PER_MM)} re`;
    if (options.fill !== undefined) {
      this.page.ops.push("q", colorOp(options.fill, false), box, stroke ? "B" : "f", "Q");
    } else this.page.ops.push(box, "S");
    return this;
  }

  /** Точка листа (мм) → координаты PDF (pt). */
  private pt(x: number, y: number): string {
    return `${num(x * PT_PER_MM)} ${num((this.pageH - y) * PT_PER_MM)}`;
  }

  /** Заливка и/или контур фигуры своими цветами, не меняя текущих. */
  private paint(path: string, options: { fill?: Color; stroke?: Color; lineWidth?: number }): this {
    const ops = ["q"];
    if (options.fill !== undefined) ops.push(colorOp(options.fill, false));
    if (options.stroke !== undefined) ops.push(colorOp(options.stroke, true));
    if (options.lineWidth !== undefined) ops.push(`${num(options.lineWidth * PT_PER_MM)} w`);
    const op = options.fill !== undefined ? (options.stroke !== undefined ? "B" : "f") : "S";
    ops.push(path, op, "Q");
    this.page.ops.push(...ops);
    return this;
  }

  /** Прямоугольник со скруглёнными углами (r — радиус, мм). */
  roundRect(x: number, y: number, w: number, h: number, r: number, options: { fill?: Color; stroke?: Color; lineWidth?: number }): this {
    const k = Math.max(0, Math.min(r, w / 2, h / 2));
    const c = k * (1 - KAPPA);
    const path = [
      `${this.pt(x + k, y)} m`,
      `${this.pt(x + w - k, y)} l`,
      `${this.pt(x + w - c, y)} ${this.pt(x + w, y + c)} ${this.pt(x + w, y + k)} c`,
      `${this.pt(x + w, y + h - k)} l`,
      `${this.pt(x + w, y + h - c)} ${this.pt(x + w - c, y + h)} ${this.pt(x + w - k, y + h)} c`,
      `${this.pt(x + k, y + h)} l`,
      `${this.pt(x + c, y + h)} ${this.pt(x, y + h - c)} ${this.pt(x, y + h - k)} c`,
      `${this.pt(x, y + k)} l`,
      `${this.pt(x, y + c)} ${this.pt(x + c, y)} ${this.pt(x + k, y)} c`,
      "h",
    ].join(" ");
    return this.paint(path, options);
  }

  circle(cx: number, cy: number, r: number, options: { fill?: Color; stroke?: Color; lineWidth?: number }): this {
    const c = r * KAPPA;
    const path = [
      `${this.pt(cx + r, cy)} m`,
      `${this.pt(cx + r, cy + c)} ${this.pt(cx + c, cy + r)} ${this.pt(cx, cy + r)} c`,
      `${this.pt(cx - c, cy + r)} ${this.pt(cx - r, cy + c)} ${this.pt(cx - r, cy)} c`,
      `${this.pt(cx - r, cy - c)} ${this.pt(cx - c, cy - r)} ${this.pt(cx, cy - r)} c`,
      `${this.pt(cx + c, cy - r)} ${this.pt(cx + r, cy - c)} ${this.pt(cx + r, cy)} c`,
      "h",
    ].join(" ");
    return this.paint(path, options);
  }

  /** Ломаная со скруглёнными концами и стыками — галочки, стрелки. */
  polyline(points: ReadonlyArray<readonly [number, number]>, options: { color: Color; width: number }): this {
    if (points.length < 2) return this;
    const path = points.map(([x, y], i) => `${this.pt(x, y)} ${i ? "l" : "m"}`).join(" ");
    this.page.ops.push("q", "1 J 1 j");
    this.paint(path, { stroke: options.color, lineWidth: options.width });
    this.page.ops.push("Q");
    return this;
  }

  /**
   * Много прямоугольников одной заливкой (QR-код): один контур — без
   * светлых швов между соседними модулями, которые дают отдельные заливки.
   */
  fillRects(rects: ReadonlyArray<readonly [x: number, y: number, w: number, h: number]>, color: Color): this {
    if (!rects.length) return this;
    const path = rects
      .map(([x, y, w, h]) => `${num(x * PT_PER_MM)} ${num((this.pageH - y - h) * PT_PER_MM)} ${num(w * PT_PER_MM)} ${num(h * PT_PER_MM)} re`)
      .join(" ");
    return this.paint(path, { fill: color });
  }

  output(): Buffer {
    const objects: Array<string | Buffer> = [];
    const reserve = () => objects.push("");
    const set = (id: number, body: string | Buffer) => {
      objects[id - 1] = body;
    };
    const stream = (dict: string, data: Buffer) =>
      Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);

    const catalog = reserve();
    const pagesId = reserve();
    // Обычный шрифт — всегда (как в счетах и УПД), жирный — если им что-то написано.
    const fontRefs: string[] = [];
    for (const entry of this.fonts) {
      if (entry.key !== "F1" && entry.used.size === 0) continue;
      const type0 = reserve();
      const cidFont = reserve();
      const descriptor = reserve();
      const fontFile = reserve();
      const toUnicode = reserve();
      fontRefs.push(`/${entry.key} ${type0} 0 R`);

      const font = entry.font;
      const scale = (v: number) => Math.round((v * 1000) / font.unitsPerEm);
      const gids = Array.from(entry.used.keys()).sort((a, b) => a - b);
      // Подмножество шрифта по стандарту PDF помечается префиксом «ABCDEF+».
      let hash = entry.key === "F1" ? 0 : 7;
      for (const g of gids) hash = (hash * 31 + g) >>> 0;
      const tag = Array.from({ length: 6 }, (_, i) => String.fromCharCode(65 + (Math.floor(hash / 26 ** i) % 26))).join("");
      const name = `${tag}+${font.postscriptName}`;

      // Только глифы этого документа: файл в десятки КБ вместо сотен.
      const subset = subsetTrueType(font, gids);
      set(fontFile, stream(`/Filter /FlateDecode /Length1 ${subset.length}`, deflateSync(subset)));
      set(
        descriptor,
        `<< /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [${font.bbox.map(scale).join(" ")}] /ItalicAngle 0 ` +
          `/Ascent ${scale(font.ascent)} /Descent ${scale(font.descent)} /CapHeight ${scale(font.capHeight)} /StemV ${entry.key === "F1" ? 80 : 140} /FontFile2 ${fontFile} 0 R >>`,
      );
      const widths = gids.map((g) => `${g} [${scale(font.advance(g))}]`).join(" ");
      set(
        cidFont,
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ` +
          `/FontDescriptor ${descriptor} 0 R /DW ${scale(font.advance(0))} /W [${widths}] /CIDToGIDMap /Identity >>`,
      );
      set(type0, `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${toUnicode} 0 R >>`);

      const utf16 = (cp: number) => Buffer.from(String.fromCodePoint(cp), "utf16le").swap16().toString("hex").toUpperCase();
      const chunks: string[] = [];
      for (let i = 0; i < gids.length; i += 100) {
        const part = gids.slice(i, i + 100);
        chunks.push(`${part.length} beginbfchar\n${part.map((g) => `<${g.toString(16).padStart(4, "0").toUpperCase()}> <${utf16(entry.used.get(g)!)}>`).join("\n")}\nendbfchar`);
      }
      const cmap =
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n" +
        "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n" +
        "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n" +
        chunks.join("\n") +
        "\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend";
      set(toUnicode, stream("/Filter /FlateDecode", deflateSync(Buffer.from(cmap, "latin1"))));
    }
    const info = reserve();

    const pageIds: number[] = [];
    for (const page of this.pages) {
      const contentId = reserve();
      const pageId = reserve();
      set(contentId, stream("/Filter /FlateDecode", deflateSync(Buffer.from(page.ops.join("\n"), "latin1"))));
      set(
        pageId,
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(this.pageW * PT_PER_MM)} ${num(this.pageH * PT_PER_MM)}] ` +
          `/Resources << /Font << ${fontRefs.join(" ")} >> >> /Contents ${contentId} 0 R >>`,
      );
      pageIds.push(pageId);
    }
    set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
    set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    const text16 = (s: string) => `<FEFF${Buffer.from(s, "utf16le").swap16().toString("hex").toUpperCase()}>`;
    set(info, `<< /Producer (TasksFlow) ${this.title ? `/Title ${text16(this.title)} ` : ""}>>`);

    const parts: Buffer[] = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
    let offset = parts[0].length;
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(offset);
      const chunk = Buffer.concat([
        Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
        typeof body === "string" ? Buffer.from(body, "latin1") : body,
        Buffer.from("\nendobj\n", "latin1"),
      ]);
      parts.push(chunk);
      offset += chunk.length;
    });
    const xref =
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
      offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
      `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
    parts.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(parts);
  }
}

export type TableColumn = { width: number; align?: Align };

export type TableOptions = {
  x: number;
  y: number;
  columns: TableColumn[];
  head?: string[][];
  body: string[][];
  foot?: string[][];
  size: number;
  headSize?: number;
  padding?: number;
  headFill?: number;
  footFill?: number;
  /** Нижняя граница страницы: ниже — новая страница и снова шапка. */
  bottom: number;
  /** Верх новой страницы. */
  top: number;
};

/**
 * Таблица с сеткой: высота строки — по самой высокой ячейке, длинный
 * текст переносится. Возвращает y под таблицей.
 */
export function drawTable(doc: PdfDocument, options: TableOptions): number {
  const pad = options.padding ?? 1;
  const headSize = options.headSize ?? options.size;
  let y = options.y;

  const rowHeight = (cells: string[], size: number) =>
    Math.max(
      ...cells.map((cell, i) => doc.wrap(cell ?? "", options.columns[i].width - pad * 2, size).length * doc.lineHeight(size) + pad * 2),
    );

  const drawRow = (cells: string[], size: number, fill?: number) => {
    const h = rowHeight(cells, size);
    let x = options.x;
    cells.forEach((cell, i) => {
      const col = options.columns[i];
      doc.rect(x, y, col.width, h, fill === undefined ? {} : { fill, stroke: true });
      const lines = doc.wrap(cell ?? "", col.width - pad * 2, size);
      const tx = col.align === "right" ? x + col.width - pad : col.align === "center" ? x + col.width / 2 : x + pad;
      // Базовая линия первой строки — на высоте заглавной буквы от верха.
      doc.lines(lines, tx, y + pad + doc.lineHeight(size) * 0.78, { align: col.align ?? "left", size });
      x += col.width;
    });
    y += h;
  };

  const head = () => {
    for (const row of options.head ?? []) drawRow(row, headSize, options.headFill);
  };
  head();
  for (const row of options.body) {
    if (y + rowHeight(row, options.size) > options.bottom) {
      doc.addPage();
      y = options.top;
      head();
    }
    drawRow(row, options.size);
  }
  for (const row of options.foot ?? []) {
    if (y + rowHeight(row, options.size) > options.bottom) {
      doc.addPage();
      y = options.top;
    }
    drawRow(row, options.size, options.footFill);
  }
  return y;
}
