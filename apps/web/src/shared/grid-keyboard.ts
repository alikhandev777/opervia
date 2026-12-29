/**
 * Spreadsheet-style arrow keys for every editable table in the app.
 *
 * In a field inside a table cell:
 * - Up / Down move to the field in the same column of the previous / next row.
 * - Left / Right move to the previous / next field in the row, once the caret is at the start / end
 *   of the text (or the whole text is selected), so editing inside a field still works.
 *
 * Fields whose own arrow keys matter keep them: dates, numbers and ranges, and Up / Down on
 * selects. A table (or any ancestor) marked `data-grid-nav="off"` opts out, and a handler that
 * already called `preventDefault()` wins.
 */
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const FIELD =
  'input:not([type="hidden"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)';
const OWN_ARROWS = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'number', 'range']);

const isField = (el: EventTarget | null): el is Field =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLSelectElement ||
  el instanceof HTMLTextAreaElement;

/** Caret position checks; fields without a text caret (checkbox, select) are always "at the edge". */
function atEdge(el: Field, side: 'start' | 'end') {
  if (el instanceof HTMLSelectElement) return true;
  let start: number | null;
  let end: number | null;
  try {
    start = el.selectionStart;
    end = el.selectionEnd;
  } catch {
    return true;
  }
  if (start === null || end === null) return true;
  const length = el.value.length;
  if (start === 0 && end === length) return true;
  return side === 'start' ? start === 0 && end === 0 : start === length && end === length;
}

function focus(el: Field) {
  el.focus();
  if (el instanceof HTMLInputElement && !OWN_ARROWS.has(el.type)) {
    try {
      el.select();
    } catch {
      // Not every input type supports selection.
    }
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing)
    return;
  const key = e.key;
  if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowRight')
    return;
  const el = e.target;
  if (!isField(el)) return;
  const cell = el.closest('td, th');
  const row = cell?.parentElement;
  if (!(cell instanceof HTMLTableCellElement) || !(row instanceof HTMLTableRowElement)) return;
  if (el.closest('[data-grid-nav="off"]')) return;
  if (el instanceof HTMLInputElement && OWN_ARROWS.has(el.type)) return;
  const vertical = key === 'ArrowUp' || key === 'ArrowDown';
  if (vertical && (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) return;

  let target: Field | undefined;
  if (vertical) {
    const inCell = [...cell.querySelectorAll<Field>(FIELD)];
    const slot = Math.max(0, inCell.indexOf(el));
    let next = key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
    while (next instanceof HTMLTableRowElement && !target) {
      const fields = next.cells[cell.cellIndex]?.querySelectorAll<Field>(FIELD);
      if (fields?.length) target = fields[Math.min(slot, fields.length - 1)];
      next = key === 'ArrowDown' ? next.nextElementSibling : next.previousElementSibling;
    }
  } else {
    if (!atEdge(el, key === 'ArrowLeft' ? 'start' : 'end')) return;
    const fields = [...row.querySelectorAll<Field>(FIELD)];
    target = fields[fields.indexOf(el) + (key === 'ArrowLeft' ? -1 : 1)];
  }
  if (!target) return;
  e.preventDefault();
  focus(target);
}

/** Installs the handler once for the whole document; returns the uninstall function. */
export function installGridKeyboard() {
  document.addEventListener('keydown', onKeyDown);
  return () => document.removeEventListener('keydown', onKeyDown);
}
