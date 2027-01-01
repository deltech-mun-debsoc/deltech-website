import ExcelJS from "exceljs"
import { MAX_TABULAR_COLUMNS, MAX_TABULAR_ROWS, parseCsvRecords } from "./tabular"

type Options = {
  headerRow?: number
  scoreHeaders?: (headers: string[]) => number
  detectLayout?: {
    worksheet?: string
    score: (headers: string[], sample: string[][]) => number
  }
}

const HEADER_SCAN_ROWS = 150
const SAMPLE_ROWS = 15

type Rows = {
  name?: string
  count: number
  width: number
  row: (index: number) => string[]
}

export async function readTabularUpload(file: File, { headerRow, scoreHeaders, detectLayout }: Options = {}) {
  const ext = file.name.split(".").pop()?.toLowerCase()
  if (ext !== "csv" && ext !== "xlsx") throw new Error("Choose an Excel (.xlsx) or CSV file.")
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("Choose a file under 10 MB.")

  const buffer = Buffer.from(await file.arrayBuffer())
  let alternatives: Rows[]
  let worksheetNames: string[] = []
  if (ext === "csv") {
    if (detectLayout?.worksheet) throw new Error("CSV files have only one sheet.")
    const contents = buffer.toString("utf8")
    alternatives = []
    let parseError: unknown
    for (const delimiter of detectLayout ? [",", "\t", ";"] : [","]) {
      try {
        const records = parseCsvRecords(contents, false, delimiter)
        const width = records.reduce((max, row) => Math.max(max, row.length), 0)
        alternatives.push({ count: records.length, width, row: (index) => records[index] ?? [] })
      } catch (error) {
        parseError ??= error
      }
    }
    if (!alternatives.length) throw parseError
  } else {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer).catch(() => { throw new Error("Could not read this Excel workbook.") })
    const visible = workbook.worksheets.filter((sheet) => sheet.state === "visible")
    const sheets = detectLayout ? visible : workbook.worksheets.slice(0, 1)
    if (!sheets.length) throw new Error("The workbook has no visible worksheets.")
    worksheetNames = sheets.map((sheet) => sheet.name)
    alternatives = sheets.filter((sheet) => !detectLayout?.worksheet || sheet.name === detectLayout.worksheet)
      .map((sheet) => ({
        name: sheet.name,
        count: sheet.rowCount,
        width: sheet.columnCount,
        row: (index) => {
          const row = sheet.getRow(index + 1)
          return Array.from({ length: Math.min(row.cellCount, MAX_TABULAR_COLUMNS) }, (_, column) => row.getCell(column + 1).text)
        },
      }))
    if (!alternatives.length) throw new Error("Choose a visible worksheet by its exact name.")
  }

  // The ordinary upload path keeps its first-tab behavior. Delegate imports can
  // compare layouts, but never pair or append rows across worksheets.
  let source = alternatives[0]
  let index = -1
  let ambiguousLayout = false
  let headerDetected = false
  if (detectLayout) {
    let best = 0
    for (const candidate of alternatives) {
      if (candidate.count > MAX_TABULAR_ROWS + 1 || candidate.width > MAX_TABULAR_COLUMNS) continue
      const scanLength = Math.min(candidate.count, HEADER_SCAN_ROWS + SAMPLE_ROWS)
      const scan = Array.from({ length: scanLength }, (_, i) => candidate.row(i))
      const eligible = headerRow === undefined ? scan.slice(0, HEADER_SCAN_ROWS).map((_, i) => i) : [headerRow - 1]
      for (const rowIndex of eligible) {
        const row = scan[rowIndex] ?? (rowIndex >= 0 && rowIndex < candidate.count ? candidate.row(rowIndex) : [])
        if (!row.some((cell) => cell.trim())) continue
        const sample = rowIndex < HEADER_SCAN_ROWS
          ? scan.slice(rowIndex + 1, rowIndex + 1 + SAMPLE_ROWS)
          : Array.from({ length: Math.min(SAMPLE_ROWS, candidate.count - rowIndex - 1) }, (_, i) => candidate.row(rowIndex + i + 1))
        const score = detectLayout.score(uniqueHeaders(row, row.length), sample)
        if (score === best && score > 0 && candidate.name && source.name !== candidate.name) ambiguousLayout = true
        if (score <= best) continue
        headerDetected = true
        ambiguousLayout = false
        best = score
        index = rowIndex
        source = candidate
      }
    }
    if (!headerDetected) {
      source = alternatives.find((candidate) => candidate.count > 1 && candidate.width > 1 &&
        candidate.count <= MAX_TABULAR_ROWS + 1 && candidate.width <= MAX_TABULAR_COLUMNS) ?? source
    }
  }
  checkDimensions(source.count, source.width)
  if (headerRow !== undefined) index = headerRow - 1
  if (index < 0 && headerRow === undefined) {
    for (let i = 0; i < source.count; i++) {
      if (source.row(i).some((cell) => cell.trim())) { index = i; break }
    }
    if (!detectLayout && scoreHeaders) {
      let topScore = 1
      for (let i = 0; i < Math.min(source.count, 12); i++) {
        const score = scoreHeaders(source.row(i))
        if (score > topScore) { topScore = score; index = i }
      }
    }
  }
  if (!Number.isInteger(index) || index < 0 || index >= source.count || !source.row(index).some((cell) => cell.trim())) {
    throw new Error("Choose the row that contains your column headings.")
  }

  const heading = source.row(index)
  const headers = uniqueHeaders(heading, source.width)
  const headingKey = rowKey(heading, source.width)
  const skipRepeatedHeadings = detectLayout && heading.filter((cell) => cell.trim()).length > 1
  let repeatedHeaders = 0
  const rows: Record<string, string>[] = []
  for (let i = index + 1; i < source.count; i++) {
    const row = source.row(i)
    if (!row.some((cell) => cell.trim())) continue
    if (skipRepeatedHeadings && rowKey(row, source.width) === headingKey) {
      repeatedHeaders++
      continue
    }
    rows.push(Object.fromEntries(headers.map((header, column) => [header, row[column]?.trim() ?? ""])))
  }
  if (!rows.length) throw new Error("There are no data rows below the headings.")
  const preamble = detectLayout ? Array.from({ length: Math.min(index, HEADER_SCAN_ROWS) }, (_, i) => source.row(i)) : []
  return { rows, headers, preamble, headerRow: index + 1, worksheet: source.name, worksheetNames, ambiguousLayout, headerDetected, repeatedHeaders }
}

function rowKey(row: string[], width: number): string {
  return JSON.stringify(Array.from({ length: width }, (_, i) => row[i]?.trim().toLowerCase() ?? ""))
}

function uniqueHeaders(row: string[], width: number): string[] {
  const used = new Set<string>()
  return Array.from({ length: width }, (_, column) => {
    const base = row[column]?.trim() || `Column ${column + 1}`
    let label = base
    for (let copy = 2; used.has(label.toLowerCase()); copy++) label = `${base} (${copy})`
    used.add(label.toLowerCase())
    return label
  })
}

function checkDimensions(rowCount: number, columnCount: number) {
  if (rowCount > MAX_TABULAR_ROWS + 1 || columnCount > MAX_TABULAR_COLUMNS) {
    throw new Error(`Imports are limited to ${MAX_TABULAR_ROWS} rows and ${MAX_TABULAR_COLUMNS} columns.`)
  }
}
