"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { audit } from "@/lib/audit"
import { requireStaff } from "@/lib/authz"
import { CALL_OUTCOMES, DEFAULT_CALL_COOLDOWN_HOURS, normalizeOutreachPhone, type OutreachImportRow } from "@/lib/outreach-calls"
import { prisma } from "@/lib/prisma"
import { readTabularUpload } from "@/lib/tabular-upload"

const PATH = "/admin/outreach/calls"
const DEFAULT_HOLD_MS = DEFAULT_CALL_COOLDOWN_HOURS * 60 * 60 * 1000
const MAX_IMPORT = 1000

const columns = {
  name: ["name", "full name", "person", "contact name", "delegate name", "candidate name"],
  phone: ["phone", "phone number", "mobile", "mobile number", "whatsapp", "whatsapp number", "contact number", "contact no"],
  email: ["email", "email address", "email id", "e-mail"],
  institution: ["institution", "college", "school", "university", "organisation", "organization"],
}

const headerKey = (header: string) => header.toLowerCase().trim().replace(/[^a-z0-9]+/g, " ").trim()

export async function previewCallImport(form: FormData) {
  await requireStaff()
  const file = form.get("file")
  if (!(file instanceof File)) return { success: false as const, error: "Choose a spreadsheet." }
  try {
    const { headers, rows } = await readTabularUpload(file, {
      scoreHeaders: (headings) => ["name", "phone"].filter((field) => headings.some((h) => columns[field as "name" | "phone"].includes(headerKey(h)))).length,
    })
    if (rows.length > MAX_IMPORT) return { success: false as const, error: `Upload at most ${MAX_IMPORT} contacts at a time.` }
    const name = headers.find((h) => columns.name.includes(headerKey(h)))
    const phone = headers.find((h) => columns.phone.includes(headerKey(h)))
    if (!name || !phone) return { success: false as const, error: "Name the required columns Name and Phone or WhatsApp." }
    const email = headers.find((h) => columns.email.includes(headerKey(h)))
    const institution = headers.find((h) => columns.institution.includes(headerKey(h)))
    const draft: OutreachImportRow[] = rows.map((row) => ({
      name: row[name],
      phone: row[phone],
      email: email ? row[email] : "",
      institution: institution ? row[institution] : "",
    }))
    const valid = draft.filter((r) => r.name.trim() && normalizeOutreachPhone(r.phone))
    return { success: true as const, rows: valid, invalid: draft.length - valid.length, filename: file.name }
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Could not read the spreadsheet." }
  }
}

const importSchema = z.array(z.object({ name: z.string(), phone: z.string(), email: z.string(), institution: z.string() })).min(1).max(MAX_IMPORT)

export async function importCallContacts(input: OutreachImportRow[], sourceLabel: string) {
  const session = await requireStaff()
  const parsed = importSchema.safeParse(input)
  const source = sourceLabel.trim()
  if (!parsed.success || !source || source.length > 160) {
    return { success: false as const, error: "Choose a contact source and a valid spreadsheet." }
  }
  const unique = new Map<string, { name: string; phone: string; email: string | null; institution: string | null; source: string }>()
  let invalid = 0
  for (const row of parsed.data) {
    const phone = normalizeOutreachPhone(row.phone)
    const name = row.name.trim().slice(0, 160)
    const email = row.email.trim().toLowerCase()
    if (!phone || !name) {
      invalid++
      continue
    }
    if (!unique.has(phone)) unique.set(phone, {
      name, phone,
      email: z.email().safeParse(email).success ? email : null,
      institution: row.institution.trim().slice(0, 160) || null,
      source,
    })
  }
  const { count } = await prisma.outreachContact.createMany({ data: [...unique.values()], skipDuplicates: true })
  const duplicates = input.length - count - invalid
  await audit(session.user?.email ?? "staff", "outreach.calls.import", "OutreachContact", undefined, { count, duplicates, invalid, source })
  revalidatePath(PATH)
  return { success: true as const, added: count, duplicates, invalid }
}

export async function startOutreachCall(contactId: string) {
  const session = await requireStaff()
  const caller = session.user?.email
  if (!caller) return { success: false as const, error: "Your staff account needs an email address." }
  const now = new Date()
  const available = [{ nextCallAt: null }, { nextCallAt: { lte: now } }]
  const started = await prisma.$transaction(async (tx) => {
    const locked = await tx.outreachContact.updateMany({
      where: { id: contactId, doNotCall: false, OR: available },
      data: { nextCallAt: new Date(now.getTime() + DEFAULT_HOLD_MS) },
    })
    if (locked.count) return tx.outreachCall.create({ data: { contactId, caller, startedAt: now }, select: { id: true } })
    const latest = await tx.outreachCall.findFirst({
      where: { contactId, contact: { doNotCall: false } },
      orderBy: { startedAt: "desc" },
      select: { id: true, caller: true, outcome: true, startedAt: true },
    })
    return latest?.caller === caller && !latest.outcome && now.getTime() - latest.startedAt.getTime() < DEFAULT_HOLD_MS
      ? { id: latest.id } : null
  })
  if (!started) return { success: false as const, error: "This contact is on cooldown, blocked, or already assigned to another caller." }
  revalidatePath(PATH)
  return { success: true as const, id: started.id }
}

const outcomeSchema = z.object({
  outcome: z.enum(["reached", "no_answer", "busy", "wrong_number", "do_not_call", "not_called"]),
  note: z.string().trim().max(500),
  cooldown: z.union([z.literal(24), z.literal(48), z.literal(72), z.literal(168)]),
})

export async function finishOutreachCall(callId: string, input: { outcome: string; note: string; cooldown: number }) {
  const session = await requireStaff()
  const caller = session.user?.email
  const parsed = outcomeSchema.safeParse(input)
  if (!caller || !parsed.success) return { success: false as const, error: "Choose a call outcome and keep the note under 500 characters." }
  const { outcome, note, cooldown } = parsed.data
  const result = await prisma.$transaction(async (tx) => {
    const call = await tx.outreachCall.findUnique({ where: { id: callId, caller }, select: { contactId: true, startedAt: true } })
    if (!call) return false
    const changed = await tx.outreachCall.updateMany({ where: { id: callId, outcome: null }, data: { outcome, note: note || null } })
    if (!changed.count) return false
    if (outcome === "do_not_call" || outcome === "wrong_number") {
      await tx.outreachContact.update({ where: { id: call.contactId }, data: { doNotCall: true, nextCallAt: null } })
    } else {
      await tx.outreachContact.updateMany({
        where: { id: call.contactId, doNotCall: false, nextCallAt: new Date(call.startedAt.getTime() + DEFAULT_HOLD_MS) },
        data: { nextCallAt: outcome === "not_called" ? null : new Date(Date.now() + cooldown * 60 * 60 * 1000) },
      })
    }
    return true
  })
  if (!result) return { success: false as const, error: "This call is already logged or could not be found." }
  revalidatePath(PATH)
  return { success: true as const }
}

export async function getOutreachCallHistory(contactId: string) {
  await requireStaff()
  const rows = await prisma.outreachCall.findMany({
    where: { contactId },
    orderBy: { startedAt: "desc" },
    take: 30,
    select: { id: true, caller: true, startedAt: true, outcome: true, note: true },
  })
  return rows.map((row) => ({
    ...row,
    startedAt: row.startedAt.toISOString(),
    outcome: row.outcome ? CALL_OUTCOMES[row.outcome as keyof typeof CALL_OUTCOMES] ?? row.outcome : "Call started",
  }))
}
