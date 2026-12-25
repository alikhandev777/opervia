export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false;
  const text = input.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && char === ',') {
      row.push(cell);
      cell = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  if (quoted) throw new Error('Unable to read report data.');
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
export function reportHtml(title: string, subtitle: string, content: string) {
  const rows = parseCsv(content);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{margin:28px}body{font-family:Arial,sans-serif;color:#172b42;font-size:10px}header{border-bottom:3px solid #006b73;margin-bottom:20px;padding-bottom:12px}h1{font-size:20px;color:#006b73}p{white-space:pre-wrap}table{width:100%;border-collapse:collapse;table-layout:fixed}td{border-bottom:1px solid #d4d4d8;padding:7px;overflow-wrap:anywhere;white-space:pre-wrap}tr{break-inside:avoid}tr:nth-child(odd){background:#edf6f6}</style></head><body><header><strong>Opervia</strong><h1>${escape(title)}</h1><p>${escape(subtitle)}</p></header><table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</table></body></html>`;
}
