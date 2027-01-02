import ExcelJS from "exceljs"
import { NextRequest, NextResponse } from "next/server"
import { requireStaff } from "@/lib/authz"
import { formatDateTime } from "@/lib/datetime"
import { CALL_OUTCOMES, outreachContactWhere } from "@/lib/outreach-calls"
import { prisma } from "@/lib/prisma"

const MAX_EXPORT = 25_000
const outcomeLabel = (outcome: string | null) => outcome ? CALL_OUTCOMES[outcome as keyof typeof CALL_OUTCOMES] ?? outcome : "Started"

export async function GET(request: NextRequest) {
  await requireStaff()
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 160)
  const view = request.nextUrl.searchParams.get("view") ?? "all"
  const now = new Date()
  const where = outreachContactWhere(q, view, now)
  const [contacts, history] = await Promise.all([
    prisma.outreachContact.findMany({
      where, orderBy: [{ name: "asc" }, { id: "asc" }], take: MAX_EXPORT + 1,
      include: { calls: { orderBy: { startedAt: "desc" }, take: 1 } },
    }),
    prisma.outreachCall.findMany({
      where: { contact: where }, orderBy: [{ startedAt: "desc" }, { id: "asc" }], take: MAX_EXPORT + 1,
      include: { contact: { select: { name: true, phone: true, source: true } } },
    }),
  ])
  if (contacts.length > MAX_EXPORT || history.length > MAX_EXPORT) {
    return new NextResponse("Narrow the call-list filters before exporting.", { status: 413 })
  }

  const book = new ExcelJS.Workbook()
  const list = book.addWorksheet("Call list")
  list.addRow(["Contact", "Phone", "Email", "Institution", "Source", "Last caller", "Last call (IST)", "Outcome", "Latest note", "Next call (IST)", "Status"])
  list.addRows(contacts.map((contact) => {
    const last = contact.calls[0]
    const state = contact.doNotCall ? "Do not call" : contact.nextCallAt && contact.nextCallAt > now ? "Cooldown" : "Ready"
    return [contact.name, contact.phone, contact.email ?? "", contact.institution ?? "", contact.source,
      last?.caller ?? "", last ? formatDateTime(last.startedAt) : "", last ? outcomeLabel(last.outcome) : "Never called",
      last?.note ?? "", contact.nextCallAt ? formatDateTime(contact.nextCallAt) : "", state]
  }))
  const log = book.addWorksheet("Call history")
  log.addRow(["Contact", "Phone", "Source", "Called by", "When (IST)", "Outcome", "Note"])
  log.addRows(history.map((call) => [
    call.contact.name, call.contact.phone, call.contact.source, call.caller, formatDateTime(call.startedAt), outcomeLabel(call.outcome), call.note ?? "",
  ]))
  for (const sheet of [list, log]) {
    sheet.views = [{ state: "frozen", ySplit: 1 }]
    sheet.autoFilter = { from: "A1", to: { row: 1, column: sheet.columnCount } }
    sheet.getRow(1).font = { bold: true }
    sheet.columns.forEach((column, index) => { column.width = index === 0 ? 28 : 23 })
  }

  const content = await book.xlsx.writeBuffer()
  return new NextResponse(new Uint8Array(content), { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": 'attachment; filename="outreach-calls.xlsx"',
    "Cache-Control": "private, no-store",
  } })
}
