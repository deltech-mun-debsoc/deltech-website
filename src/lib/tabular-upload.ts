import ExcelJS from "exceljs"
import { MAX_TABULAR_COLUMNS, MAX_TABULAR_ROWS, parseCsvRecords } from "./tabular"

type Options = { headerRow?: number; scoreHeaders?: (headers: string[]) => number }

export async function readTabularUpload(file: File, { headerRow, scoreHeaders }: Options = {}) {
  const ext = file.name.split(".").pop()?.toLowerCase()
  if (ext !== "csv" && ext !== "xlsx") throw new Error("Choose an Excel (.xlsx) or CSV file.")
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("Choose a file under 10 MB.")

  const buffer = Buffer.from(await file.arrayBuffer())
  let records: string[][]
  if (ext === "csv") {
    records = parseCsvRecords(buffer.toString("utf8"), false)
  } else {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer).catch(() => { throw new Error("Could not read this Excel workbook.") })
    const sheet = workbook.worksheets[0]
    if (!sheet) throw new Error("The workbook has no worksheets.")
    checkDimensions(sheet.rowCount, sheet.columnCount)
    records = Array.from({ length: sheet.rowCount }, (_, index) => {
      const row = sheet.getRow(index + 1)
      return Array.from({ length: row.cellCount }, (_, column) => row.getCell(column + 1).text)
    })
  }

  const columnCount = records.reduce((max, row) => Math.max(max, row.length), 0)
  checkDimensions(records.length, columnCount)
  let index = headerRow === undefined ? records.findIndex((row) => row.some((cell) => cell.trim())) : headerRow - 1
  if (headerRow === undefined && scoreHeaders) {
    let topScore = 1
    records.slice(0, 12).forEach((row, rowIndex) => {
      const score = scoreHeaders(row)
      if (score > topScore) {
        index = rowIndex
        topScore = score
      }
    })
  }
  if (!Number.isInteger(index) || !records[index]?.some((cell) => cell.trim())) throw new Error("Choose the row that contains your column headings.")

  // Keep repeated and blank headings addressable as independent columns.
  const used = new Set<string>()
  const headers = Array.from({ length: columnCount }, (_, column) => {
    const base = records[index][column]?.trim() || `Column ${column + 1}`
    let label = base
    for (let copy = 2; used.has(label.toLowerCase()); copy++) label = `${base} (${copy})`
    used.add(label.toLowerCase())
    return label
  })
  const rows = records.slice(index + 1)
    .filter((row) => row.some((cell) => cell.trim()))
    .map((row) => Object.fromEntries(headers.map((header, i) => [header, row[i]?.trim() ?? ""])))
  if (!rows.length) throw new Error("There are no data rows below the headings.")
  return { rows, headers, headerRow: index + 1 }
}

function checkDimensions(rowCount: number, columnCount: number) {
  if (rowCount > MAX_TABULAR_ROWS + 1 || columnCount > MAX_TABULAR_COLUMNS) {
    throw new Error(`Imports are limited to ${MAX_TABULAR_ROWS} rows and ${MAX_TABULAR_COLUMNS} columns.`)
  }
}
