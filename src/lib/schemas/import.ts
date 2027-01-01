import { z } from "zod"

export const IMPORT_FIELDS = [
  { key: "fullName",    label: "Full name",              required: true  },
  { key: "email",       label: "Email address",          required: true  },
  { key: "whatsapp",    label: "Phone / WhatsApp",       required: false },
  { key: "institution", label: "Institution",            required: false },
  { key: "committee",   label: "Committee pref 1",       required: false },
  { key: "portfolio",   label: "Portfolio / Country 1",  required: false },
  { key: "committee2",  label: "Committee pref 2",       required: false },
  { key: "portfolio2",  label: "Portfolio / Country 2",  required: false },
  { key: "committee3",  label: "Committee pref 3",       required: false },
  { key: "portfolio3",  label: "Portfolio / Country 3",  required: false },
  { key: "note",        label: "Note / remark",          required: false },
] as const

export type ImportFieldKey = (typeof IMPORT_FIELDS)[number]["key"]

// Row errors are stored as "field: message" (zod's path and message). Shown to
// staff as the column's own label, so "fullName: Required" reads "Full name: missing".
export function readableRowError(error: string): string {
  const m = /^(\w+): (.*)$/.exec(error)
  if (!m) return error
  const label = IMPORT_FIELDS.find((f) => f.key === m[1])?.label ?? m[1]
  const unresolved = /^did not resolve(?: \((.*)\))?$/.exec(m[2])
  const message =
    m[2] === "Required"
      ? "missing"
      : unresolved
        ? `${unresolved[1] ? `"${unresolved[1]}"` : "the answer"} is not one of our committees; choose which one they meant`
        : m[2]
  return `${label}: ${message}`
}

export type ColumnMapping = Partial<Record<ImportFieldKey, string>>

const STANDARD_HEADINGS: Partial<Record<ImportFieldKey, string[]>> = {
  fullName: ["full name", "name", "delegate name", "name of delegate", "participant name", "name of participant", "student name", "delegate full name", "participant s name", "name of the delegate", "name of the participant"],
  email: ["email", "email address", "email id", "delegate email", "student email", "personal email", "mail id", "mail address", "email of delegate", "email id of delegate"],
  whatsapp: ["whatsapp", "whatsapp number", "phone", "phone number", "mobile", "mobile number", "contact number", "contact no", "delegate phone", "whatsapp no", "mobile no", "phone no"],
  institution: ["institution", "college", "school", "university", "college name", "name of institution", "institution name"],
  note: ["note", "remarks", "comments", "special requests", "remarks if any", "notes if any"],
}

function fieldForHeading(header: string): ImportFieldKey | undefined {
  const label = header.toLowerCase().normalize("NFKC")
    .replace(/e[ -]mail/g, "email")
    .replace(/\b(?:1st|first)\b/g, "1").replace(/\b(?:2nd|second)\b/g, "2").replace(/\b(?:3rd|third)\b/g, "3")
    .replace(/[^a-z0-9]+/g, " ").trim()
  for (const { key } of IMPORT_FIELDS) {
    if (STANDARD_HEADINGS[key]?.includes(label)) return key
  }
  const words = label.split(" ")
  if (words.some((word) => !/^(committee|council|portfolio|country|character|preferred|preference|pref|choice|option|name|of|the|your|delegate|\d+)$/.test(word))) return undefined
  // Merged headings such as "Committee and Portfolio" need a staff decision.
  const committee = words.some((word) => ["committee", "council"].includes(word))
  const portfolio = words.some((word) => ["portfolio", "country", "character"].includes(word))
  if (committee === portfolio) return undefined
  const tokens = words.filter((word) => /^\d+$/.test(word))
  if (tokens.length > 1 || (tokens[0] && !["1", "2", "3"].includes(tokens[0]))) return undefined
  const suffix = tokens[0] === "2" || tokens[0] === "3" ? tokens[0] : ""
  return `${committee ? "committee" : "portfolio"}${suffix}`
}

export function matchImportHeadings(headers: string[]): ColumnMapping {
  const candidates = headers.map((header) => ({ header, field: fieldForHeading(header) }))
  const mapping: ColumnMapping = {}
  for (const { key } of IMPORT_FIELDS) {
    const matching = candidates.filter(({ field }) => field === key)
    if (matching.length === 1) mapping[key] = matching[0].header
  }
  return mapping
}

export function scoreImportHeadings(headers: string[]): number {
  const mapping = matchImportHeadings(headers)
  return Object.keys(mapping).length + (mapping.fullName && mapping.email ? 3 : 0)
}

const looksLikeEmail = (text: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text.trim())

export function isNonDelegateRow(row: MappedRow): boolean {
  if (looksLikeEmail(row.email.replace(/\s+/g, ""))) return false
  if (!row.fullName && !row.email) return true
  const label = row.fullName || row.email
  return /^(?:full ?name|delegate ?name|name of (?:the )?delegate|name|participant|sr\.? ?no\.?|s\.? ?no\.?|#|count|(?:grand )?total(?: (?:amount|delegates?|fees?))?(?:\s*[-:\u2013]\s*.*)?)$/i.test(label.trim())
}

export function scoreDelegateTable(headers: string[], sample: string[][]): number {
  const mapping = matchImportHeadings(headers)
  const labels = headers.filter((cell) => !/^Column \d+$/.test(cell)).length
  if (labels < 2 || headers.some(looksLikeEmail)) return 0
  const emailColumn = headers.indexOf(mapping.email ?? "")
  const sampleWithEmail = sample.filter((row) =>
    emailColumn >= 0 ? looksLikeEmail(row[emailColumn] ?? "") : row.some(looksLikeEmail))
  if (!sampleWithEmail.length) {
    return mapping.email && mapping.fullName ? scoreImportHeadings(headers) : 0
  }
  if (!mapping.email && !mapping.fullName) return 0
  return scoreImportHeadings(headers) + 10 + Math.min(sampleWithEmail.length, 3)
}

export function suggestDelegateFileMapping(headers: string[], rows: Record<string, string>[]): ColumnMapping {
  const mapping = matchImportHeadings(headers)
  if (mapping.email) return mapping

  const used = new Set(Object.values(mapping))
  const sample = rows.slice(0, 25)
  const candidates = headers.filter((header) => {
    if (used.has(header)) return false
    const normalized = header.trim().toLowerCase()
    if (/alternate|secondary|co[- ]?delegate|coordinator|head of|parent|teacher/.test(normalized)) return false
    const filled = sample.map((row) => row[header]?.trim()).filter(Boolean) as string[]
    return filled.length >= 2 && filled.filter(looksLikeEmail).length >= filled.length * 0.75
  })
  if (candidates.length === 1) mapping.email = candidates[0]
  return mapping
}

// How committee answers are compared everywhere: case, spaces and punctuation
// do not make a different committee. Client-safe, so the review can tell which
// answers still need a person.
export function committeeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

export type CommitteeField = "committee" | "committee2" | "committee3"
export const COMMITTEE_FIELDS: CommitteeField[] = ["committee", "committee2", "committee3"]

// Committee answers in a row that name none of these committees exactly.
export function unresolvedCommittees(row: MappedRow, committeeNames: string[]): CommitteeField[] {
  const known = new Set(committeeNames.map(committeeKey))
  return COMMITTEE_FIELDS.filter((f) => row[f]?.trim() && !known.has(committeeKey(row[f]!)))
}

// These columns describe seats already recorded in the source. Keep them out of
// the delegate mapping so a spreadsheet's allotment cannot become a preference.
export function sourceAllotmentColumns(headers: string[]): string[] {
  const label = /^(?:(?:existing|current|final) )?(?:allotments?|allocations?|(?:assigned|allotted|allocated) (?:portfolios?|countries|country|seats?|committees?)|(?:portfolios?|seats?|committees?) (?:assigned|allotted|allocated))$/
  return headers.filter((heading) => label.test(heading.toLowerCase().replace(/\s+\(\d+\)$/, "").replace(/[^a-z]+/g, " ").trim()))
}

export const mappedRowSchema = z.object({
  fullName:    z.string().min(2, "Name must be at least 2 characters"),
  email:       z.string().email("Invalid email address"),
  whatsapp:    z.string().optional(),
  institution: z.string().optional(),
  committee:   z.string().optional(),
  portfolio:   z.string().optional(),
  committee2:  z.string().optional(),
  portfolio2:  z.string().optional(),
  committee3:  z.string().optional(),
  portfolio3:  z.string().optional(),
  note:        z.string().optional(),
})

export type MappedRow = z.infer<typeof mappedRowSchema>

export interface ValidatedRow {
  index:  number
  raw:    Record<string, string>
  mapped: MappedRow
  errors: string[]
  aiNote?: string
  // The AI's reading of committee answers nothing matched, for a person to accept.
  suggest?: Partial<Record<CommitteeField, string>>
  // Flagged as a non-data row (a title, a totals line).
  skip?: boolean
}

export function applyMapping(
  raw: Record<string, string>,
  mapping: ColumnMapping,
  defaultInstitution?: string,
): MappedRow {
  const get = (key: ImportFieldKey): string =>
    (mapping[key] ? (raw[mapping[key]!] ?? "") : "").trim()

  const institution = get("institution") || defaultInstitution || undefined

  return {
    fullName:    get("fullName"),
    email:       get("email").toLowerCase(),
    whatsapp:    get("whatsapp") || undefined,
    institution,
    committee:   get("committee") || undefined,
    portfolio:   get("portfolio") || undefined,
    committee2:  get("committee2") || undefined,
    portfolio2:  get("portfolio2") || undefined,
    committee3:  get("committee3") || undefined,
    portfolio3:  get("portfolio3") || undefined,
    note:        get("note") || undefined,
  }
}

export function validateRow(
  index: number,
  raw: Record<string, string>,
  mapping: ColumnMapping,
  defaultInstitution?: string,
): ValidatedRow {
  const mapped = applyMapping(raw, mapping, defaultInstitution)
  const result = mappedRowSchema.safeParse(mapped)
  const errors = result.success ? [] : result.error.issues.map((i) => i.message)
  return { index, raw, mapped, errors }
}

// The review's rows from the cleaning pass. One place, so the automatic and the
// manual mapping paths both keep the flags (a non-data row stays skipped; an AI
// committee reading stays a suggestion).
export function validatedFromCleaned(
  cleaned: (MappedRow & { _note?: string; _skip?: boolean; _suggest?: Partial<Record<CommitteeField, string>> })[],
  rawRows: Record<string, string>[],
): ValidatedRow[] {
  return cleaned.map(({ _note, _skip, _suggest, ...mapped }, i) => {
    const parse = mappedRowSchema.safeParse(mapped)
    return {
      index: i,
      raw: rawRows[i],
      mapped,
      errors: parse.success ? [] : parse.error.issues.map((e) => e.message),
      aiNote: _note,
      ...(_suggest ? { suggest: _suggest } : {}),
      ...(_skip ? { skip: true } : {}),
    }
  })
}
