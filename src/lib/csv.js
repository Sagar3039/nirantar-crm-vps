/**
 * Small CSV writer for client-side exports. Pure: importable from Node tests.
 */

/**
 * One CSV cell. Quoted always (RFC 4180); a value a spreadsheet would run as a formula (=, @, tab, CR, or +/-
 * followed by something that is not a digit - "+91..." phone numbers stay as they are) gets a leading apostrophe.
 */
export function csvCell(value) {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=@\t\r]/.test(s) || /^[+-][^\d\s]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Rows (arrays of cells, header first) -> CSV text with CRLF line ends. */
export function toCsv(rows) {
  return (Array.isArray(rows) ? rows : []).map((row) => row.map(csvCell).join(",")).join("\r\n");
}
