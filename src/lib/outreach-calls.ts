import type { Prisma } from "@/generated/prisma/client"

export const CALL_OUTCOMES = {
  reached: "Spoke to them",
  no_answer: "No answer",
  busy: "Busy",
  wrong_number: "Wrong number",
  do_not_call: "Do not call",
  not_called: "Call not made",
} as const

export const DEFAULT_CALL_COOLDOWN_HOURS = 48
export const CALL_COOLDOWN_HOURS = [24, 48, 72, 168] as const

export interface OutreachImportRow {
  name: string
  phone: string
  email: string
  institution: string
}

export function normalizeOutreachPhone(input: string): string | null {
  if (!/^\+?[0-9 ().-]+$/.test(input.trim())) return null
  let digits = input.replace(/\D/g, "")
  if (digits.startsWith("00")) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1)
  if (digits.length === 10 && !input.trimStart().startsWith("+")) digits = "91" + digits
  return /^[1-9]\d{9,14}$/.test(digits) ? `+${digits}` : null
}

export function outreachContactWhere(search: string, view: string, now = new Date()): Prisma.OutreachContactWhereInput {
  const phone = search.replace(/\D/g, "")
  return {
    AND: [
      search ? { OR: [
        { name: { contains: search, mode: "insensitive" } },
        { institution: { contains: search, mode: "insensitive" } },
        { source: { contains: search, mode: "insensitive" } },
        ...(phone ? [{ phone: { contains: phone } }] : []),
      ] } : {},
      view === "ready" ? { doNotCall: false, OR: [{ nextCallAt: null }, { nextCallAt: { lte: now } }] } : {},
      view === "waiting" ? { doNotCall: false, nextCallAt: { gt: now } } : {},
      view === "blocked" ? { doNotCall: true } : {},
    ],
  }
}
