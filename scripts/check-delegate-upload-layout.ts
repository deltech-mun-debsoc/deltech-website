import assert from "node:assert/strict"
import ExcelJS from "exceljs"
import { applyMapping, isNonDelegateRow, scoreDelegateTable, sourceAllotmentColumns, suggestDelegateFileMapping } from "../src/lib/schemas/import"
import { readTabularUpload } from "../src/lib/tabular-upload"

async function main() {
  const workbook = new ExcelJS.Workbook()
  const instructions = workbook.addWorksheet("Instructions and totals")
  instructions.addRow(["Name", "Email ID"])
  instructions.addRow(["Contact the coordinator", "Ask the secretariat"])

  const head = ["Name of the delegate", "Inbox", "Phone No.", "Committee 1", "Preferred Portfolio", "Committee 2", "Preferred Portfolio", "Remarks (if any)"]
  for (const title of ["Delegates", "Overflow"]) {
    const sheet = workbook.addWorksheet(title)
    sheet.getCell("A1").value = "College submission"
    sheet.getCell("A5").value = "Name of the Institution"
    sheet.getCell("C5").value = "Example School"
    sheet.getRow(83).values = head
    sheet.getRow(84).values = ["First Delegate", "first@example.test", "9876543210", "UNSC", "India", "UNHRC", "Japan", "Example remark"]
    sheet.getRow(85).values = head
    sheet.getRow(88).values = ["Second Delegate", "second@example.test", "9876543211", "UNHRC", "France"]
    sheet.getRow(89).values = ["Total Amount - 100"]
  }
  const xlsx = new File([new Uint8Array(await workbook.xlsx.writeBuffer())], "irregular.xlsx")
  const result = await readTabularUpload(xlsx, { detectLayout: { score: scoreDelegateTable } })
  assert.equal(result.worksheet, "Delegates")
  assert.equal(result.headerRow, 83)
  assert.equal(result.ambiguousLayout, true)
  assert.equal(result.repeatedHeaders, 1)
  assert.equal(result.rows.length, 3)
  assert.equal(result.preamble[4][2], "Example School")
  const mapping = suggestDelegateFileMapping(result.headers, result.rows)
  assert.equal(mapping.email, "Inbox")
  assert.equal(mapping.portfolio2, "Preferred Portfolio (2)")
  assert.equal(mapping.note, "Remarks (if any)")
  assert.equal(isNonDelegateRow({ fullName: "Total Amount - 100", email: "" }), true)
  const jmcColumns = ["Full Name", "Email ID", "Committee Preference 1", "Preferred Portfolio", "Allotted Portfolios"]
  const jmcFooter = { "Full Name": "", "Email ID": "Total Amount - Rs. 16,000" }
  const jmcMapping = suggestDelegateFileMapping(jmcColumns, [jmcFooter])
  assert.equal(isNonDelegateRow(applyMapping(jmcFooter, jmcMapping)), true)
  assert.equal(isNonDelegateRow({ fullName: "Total", email: "real @ example.test" }), false)
  assert.deepEqual(sourceAllotmentColumns(jmcColumns), ["Allotted Portfolios"])
  assert.equal(jmcMapping.portfolio, "Preferred Portfolio")
  assert.deepEqual(sourceAllotmentColumns(["Existing Allotment", "Assigned Seat", "Committee Preference 1"]), ["Existing Allotment", "Assigned Seat"])
  assert.equal(isNonDelegateRow({ fullName: "Total", email: "real@example.test" }), false)
  assert.equal(isNonDelegateRow({ fullName: "Incomplete delegate", email: "" }), false)
  assert.equal((await readTabularUpload(xlsx, { headerRow: 83, detectLayout: { worksheet: "Overflow", score: scoreDelegateTable } })).worksheet, "Overflow")

  const delimited = new File(["College registration\n\nName;Email ID;Committee Preference 1\nAlice;alice@example.test;UNHRC\nBob;bob@example.test;AIPPM"], "responses.csv")
  const csv = await readTabularUpload(delimited, { detectLayout: { score: scoreDelegateTable } })
  assert.equal(csv.headerRow, 3)
  assert.equal(csv.rows[1]["Email ID"], "bob@example.test")
  assert.deepEqual(suggestDelegateFileMapping(["Name", "Inbox", "Other address"], [
    { Name: "First", Inbox: "first@example.test", "Other address": "other@example.test" },
    { Name: "Second", Inbox: "second@example.test", "Other address": "second-other@example.test" },
  ]), { fullName: "Name" })
  console.log("irregular delegate workbooks, repeated headings, tab overrides and alternate CSV delimiters passed")
}
void main()
