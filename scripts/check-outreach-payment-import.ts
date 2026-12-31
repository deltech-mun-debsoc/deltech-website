import assert from "node:assert/strict"
import { normalizeOutreachPhone } from "../src/lib/outreach-calls"
import { proofFileType } from "../src/lib/payments/proof"
import { matchImportHeadings, scoreImportHeadings } from "../src/lib/schemas/import"
import { readTabularUpload } from "../src/lib/tabular-upload"

async function main() {
  const file = new File([
    "College delegate list\n\nName of Participant,E-mail ID,Committee Preference,Country Choice,Committee Preference,Second Country Choice\n"
    + "Dana,dana@example.test,UNSC,India,UNHRC,Japan\n",
  ], "delegates.csv")
  const result = await readTabularUpload(file, { scoreHeaders: scoreImportHeadings })
  assert.equal(result.headerRow, 3)
  assert.deepEqual(matchImportHeadings(result.headers), {
    fullName: "Name of Participant",
    email: "E-mail ID",
    committee: "Committee Preference",
    committee2: "Committee Preference (2)",
    portfolio: "Country Choice",
    portfolio2: "Second Country Choice",
  })
  assert.equal(result.rows[0]["Committee Preference (2)"], "UNHRC")
  assert.deepEqual(matchImportHeadings(["Email", "Email ID", "Do you know the council rules?"]), {})

  assert.equal(normalizeOutreachPhone("98765 43210"), "+919876543210")
  assert.equal(normalizeOutreachPhone("0091 98765 43210"), "+919876543210")
  assert.equal(normalizeOutreachPhone("09876543210"), "+919876543210")
  assert.equal(normalizeOutreachPhone("9876543210 / 8888888888"), null)

  assert.equal(proofFileType(Buffer.from("%PDF-1.7"))?.mime, "application/pdf")
  assert.equal(proofFileType(Buffer.from("<svg any='thing'>")), null)
  assert.equal(proofFileType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime, "image/png")
  console.log("outreach, payment proof, and spreadsheet mapping checks passed")
}

void main()
