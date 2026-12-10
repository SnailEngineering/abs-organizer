// One CSV cell, safe to open in a spreadsheet.
//
// A folder name or a provider's title is text somebody else wrote, and a cell
// that starts with `=`, `+`, `-` or `@` (or a tab or carriage return, which
// some spreadsheets skip past to find one) is read as a formula when the plan
// is opened. A leading `'` is the spreadsheet's own "this is text" mark, and
// it does not show in the cell.
const FORMULA_START = /^[=+\-@\t\r]/

function csvCell(value) {
  let s = value == null ? '' : String(value)
  if (FORMULA_START.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const csvTable = rows => rows.map(r => r.map(csvCell).join(',')).join('\n') + '\n'

module.exports = { csvCell, csvTable }
