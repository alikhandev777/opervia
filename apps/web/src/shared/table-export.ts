/**
 * Client-side table export to Excel (.xlsx) and PDF, without third-party libraries.
 * The XLSX writer emits a minimal, uncompressed Office Open XML workbook; the PDF writer a
 * landscape A4 table in the standard Helvetica font (characters outside Windows-1252 print as "?").
 */

export type ExportColumn<T> = {
  header: string;
  value: (row: T) => string | number | null;
  /** `money` and `integer` export as numbers in Excel and align right in the PDF. */
  kind?: 'text' | 'integer' | 'money';
  /** Relative width in characters. */
  width?: number;
};

export type ExportTable<T> = {
  title: string;
  /** One line under the title: filters, row count, export time. */
  subtitle: string;
  columns: ExportColumn<T>[];
  rows: T[];
};

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const NUMBER = /^-?\d+(?:\.\d+)?$/;
const text = (v: string | number | null) => (v === null ? '' : String(v));

// ---------------------------------------------------------------- XLSX

const encoder = new TextEncoder();

function xml(value: string) {
  // XML 1.0 forbids control characters other than tab, line feed and carriage return.
  return [...value]
    .filter((ch) => ch >= ' ' || ch === '\t' || ch === '\n' || ch === '\r')
    .join('')
    .replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
}

function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A ZIP archive with every entry stored (no compression), which every XLSX reader accepts. */
function zip(files: { name: string; data: string }[]) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.data);
    const crc = crc32(data);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true); // UTF-8 names
    header.setUint16(10, time, true);
    header.setUint16(12, date, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, name.length, true);
    local.push(new Uint8Array(header.buffer), name, data);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((sum, p) => sum + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return concat([...local, ...central, new Uint8Array(end.buffer)]);
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';

export function tableToXlsx<T>({ title, columns, rows }: ExportTable<T>): Blob {
  const sheetName = xml(title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1');
  const lastCell = `${columnName(columns.length - 1)}${rows.length + 1}`;
  const cell = (
    ref: string,
    value: string | number | null,
    kind: ExportColumn<T>['kind'],
    style = 0,
  ) => {
    const raw = text(value);
    if (kind && kind !== 'text' && NUMBER.test(raw)) {
      return `<c r="${ref}"${kind === 'money' ? ' s="2"' : ''}><v>${raw}</v></c>`;
    }
    return raw
      ? `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xml(raw)}</t></is></c>`
      : '';
  };
  const headerRow = `<row r="1">${columns.map((c, i) => cell(`${columnName(i)}1`, c.header, 'text', 1)).join('')}</row>`;
  const bodyRows = rows
    .map(
      (row, r) =>
        `<row r="${r + 2}">${columns.map((c, i) => cell(`${columnName(i)}${r + 2}`, c.value(row), c.kind)).join('')}</row>`,
    )
    .join('');
  const cols = columns
    .map(
      (c, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${Math.max(c.width ?? 14, c.header.length + 2)}" customWidth="1"/>`,
    )
    .join('');
  const sheet =
    `${XML_HEAD}<worksheet xmlns="${SHEET_NS}"><sheetViews><sheetView workbookViewId="0">` +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${cols}</cols><sheetData>${headerRow}${bodyRows}</sheetData><autoFilter ref="A1:${lastCell}"/></worksheet>`;
  const styles =
    `${XML_HEAD}<styleSheet xmlns="${SHEET_NS}">` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const bytes = zip([
    {
      name: '[Content_Types].xml',
      data:
        `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: `${XML_HEAD}<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      data:
        `${XML_HEAD}<workbook xmlns="${SHEET_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>` +
        `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''")}'!$A$1:$${columnName(columns.length - 1)}$${rows.length + 1}</definedName></definedNames></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data:
        `${XML_HEAD}<Relationships xmlns="${PKG_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    { name: 'xl/styles.xml', data: styles },
  ]);
  return new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

// ---------------------------------------------------------------- PDF

/** Windows-1252 code points for the characters above Latin-1 that Helvetica can print. */
const WIN_ANSI: Record<string, number> = {
  '€': 0x80,
  '…': 0x85,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '™': 0x99,
};

function pdfText(value: string) {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    const byte =
      code < 32
        ? 32
        : (code >= 32 && code < 127) || (code >= 160 && code < 256)
          ? code
          : (WIN_ANSI[ch] ?? 63);
    out += String.fromCharCode(byte);
  }
  return out;
}

/** Approximate Helvetica advance width (per 1000 em) for layout and truncation. */
function charWidth(ch: string, bold: boolean) {
  let w: number;
  if (/[0-9]/.test(ch)) w = 556;
  else if (/[ .,:;'!|il]/.test(ch)) w = 278;
  else if (/[fjrt\-()[\]]/.test(ch)) w = 333;
  else if (/[mwMW@%]/.test(ch)) w = 889;
  else if (/[A-Z]/.test(ch)) w = 680;
  else w = 556;
  return bold ? w * 1.06 : w;
}

const measure = (s: string, size: number, bold = false) =>
  [...s].reduce((sum, ch) => sum + charWidth(ch, bold), 0) * (size / 1000);

function fit(s: string, max: number, size: number, bold = false) {
  if (measure(s, size, bold) <= max) return s;
  let cut = s;
  while (cut.length > 0 && measure(`${cut}...`, size, bold) > max) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}...`;
}

const escapePdf = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

export function tableToPdf<T>({ title, subtitle, columns, rows }: ExportTable<T>): Blob {
  const [pageW, pageH, margin] = [842, 595, 36];
  const usable = pageW - margin * 2;
  const totalWeight = columns.reduce((sum, c) => sum + (c.width ?? 14), 0);
  const widths = columns.map((c) => ((c.width ?? 14) / totalWeight) * usable);
  const lefts = widths.map((_, i) => margin + widths.slice(0, i).reduce((a, b) => a + b, 0));
  const [size, rowH, pad] = [8.5, 15, 4];
  const headerY = pageH - margin - 46;
  const perPage = Math.max(1, Math.floor((headerY - rowH - margin - 14) / rowH));
  const pages = Math.max(1, Math.ceil(rows.length / perPage));

  const textAt = (font: 'F1' | 'F2', pt: number, x: number, y: number, s: string) =>
    `BT /${font} ${pt} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(s)}) Tj ET\n`;
  const cellText = (col: number, y: number, raw: string, bold: boolean) => {
    const c = columns[col]!;
    const s = fit(pdfText(raw), widths[col]! - pad * 2, size, bold);
    const right = c.kind === 'money' || c.kind === 'integer';
    const x = right ? lefts[col]! + widths[col]! - pad - measure(s, size, bold) : lefts[col]! + pad;
    return textAt(bold ? 'F2' : 'F1', size, x, y, s);
  };

  const contents: string[] = [];
  for (let p = 0; p < pages; p++) {
    let s = textAt('F2', 15, margin, pageH - margin - 14, pdfText(title));
    s += textAt('F1', 9, margin, pageH - margin - 30, fit(pdfText(subtitle), usable, 9));
    s += '0.93 g\n';
    s += `${margin} ${headerY - 5} ${usable} ${rowH} re f\n0 g\n`;
    columns.forEach((c, i) => (s += cellText(i, headerY, c.header, true)));
    const slice = rows.slice(p * perPage, (p + 1) * perPage);
    slice.forEach((row, r) => {
      const y = headerY - rowH * (r + 1);
      columns.forEach((c, i) => (s += cellText(i, y, text(c.value(row)), false)));
      s += `0.85 G 0.4 w ${margin} ${y - 5} m ${margin + usable} ${y - 5} l S 0 G\n`;
    });
    s += textAt('F1', 8, pageW - margin - 60, margin - 14, `Page ${p + 1} of ${pages}`);
    contents.push(s);
  }

  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${contents.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] =
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  contents.forEach((stream, i) => {
    objects[5 + i * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
    objects[6 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}endstream`;
  });

  // Every character is a single byte (see pdfText), so string length equals byte offset.
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = out.length;
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++)
    out += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i);
  return new Blob([bytes], { type: 'application/pdf' });
}
