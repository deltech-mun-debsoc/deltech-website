"use server"

import { prisma } from "@/lib/prisma"
import { requireStaff, requireAdmin } from "@/lib/authz"
import { audit } from "@/lib/audit"
import { RazorpayProvider } from "@/lib/payments/razorpay"
import { getActiveProvider } from "@/lib/payments"
import { delegateInclude, serializeDelegate, type SerializedDelegate, type EmailLogEntry } from "./_lib/types"
import { sendAllotmentEmail, sendPaymentConfirmed, sendDelegateNotice, noticeForTemplate, sendRegistrationEmails, type DelegateNotice } from "@/lib/resend"
import { syncSheetCell, syncSheetForDelegate } from "@/lib/sheet-sync"
import { detailedChangeMeta } from "@/lib/audit-change"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { getActiveEvent, getEventCapabilities } from "@/lib/event"
import { DTU_INSTITUTION } from "@/lib/schemas/register"

export interface DelegateEditData {
  fullName: string
  email: string
  whatsapp: string
  altPhone?: string
  institution: string
  isDtu: boolean
  rollNumber?: string
  munExperience?: string
  pref1Portfolio?: string
  pref2Portfolio?: string
  needsAccommodation: boolean
  outsideNcr: boolean
  reference?: string
}

// Fields the Google Form importer writes AND an organiser can edit here. Email is
// deliberately absent: it is the identity, and the importer never updates it.
const MANUAL_TRACKED = ["fullName", "whatsapp", "rollNumber", "munExperience", "pref1Portfolio", "pref2Portfolio"] as const

async function reloadDelegate(delegateId: string): Promise<SerializedDelegate> {
  const updated = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    include: delegateInclude,
  })
  return serializeDelegate(updated)
}

export async function updateDelegate(
  id: string,
  data: DelegateEditData,
): Promise<{ success: boolean; error?: string }> {
  const session = await requireStaff()
  try {
    const fields = {
      fullName: true,
      email: true,
      whatsapp: true,
      altPhone: true,
      institution: true,
      isDtu: true,
      rollNumber: true,
      munExperience: true,
      pref1Portfolio: true,
      pref2Portfolio: true,
      needsAccommodation: true,
      outsideNcr: true,
      reference: true,
    } as const
    const { before, after } = await prisma.$transaction(async (tx) => {
      const before = await tx.delegate.findUniqueOrThrow({ where: { id }, select: fields })
      const { manualEditedFields } = await tx.delegate.findUniqueOrThrow({
        where: { id },
        select: { manualEditedFields: true },
      })
      // A delegate imported from a Google Form response sheet is refreshed by the
      // next Refetch. Without recording what a human changed here, that refetch
      // would silently put the old answer back: someone fixes a typo'd phone
      // number, presses Refetch an hour later, and the typo returns. The importer
      // never overwrites a field listed here (see withheldManualEdits).
      const next: Record<(typeof MANUAL_TRACKED)[number], string | null> = {
        fullName: data.fullName,
        whatsapp: data.whatsapp,
        rollNumber: data.rollNumber?.trim() || null,
        munExperience: data.munExperience || null,
        pref1Portfolio: data.pref1Portfolio || null,
        pref2Portfolio: data.pref2Portfolio || null,
      }
      const touched = MANUAL_TRACKED.filter((k) => (before[k] ?? null) !== next[k])
      const after = await tx.delegate.update({
        where: { id },
        data: {
          fullName: data.fullName,
          // Email is the identity the form importer and the duplicate check match
          // on, case-insensitively. Store it the one way both compare it.
          email: data.email.trim().toLowerCase(),
          whatsapp: data.whatsapp,
          rollNumber: next.rollNumber,
          manualEditedFields: [...new Set([...manualEditedFields, ...touched])],
          altPhone: data.altPhone || null,
          institution: data.institution,
          isDtu: data.isDtu,
          munExperience: data.munExperience || null,
          pref1Portfolio: data.pref1Portfolio || null,
          pref2Portfolio: data.pref2Portfolio || null,
          needsAccommodation: data.needsAccommodation,
          outsideNcr: data.outsideNcr,
          reference: data.reference || null,
        },
        select: fields,
      })
      return { before, after }
    })
    await audit(
      session.user?.email ?? "unknown",
      "delegate.update",
      "Delegate",
      id,
      detailedChangeMeta({
        summary: `Updated ${after.fullName}'s registration details.`,
        before,
        after,
      },
      ),
    )
    return { success: true }
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === "P2002") {
      return { success: false, error: "Another delegate already uses this email." }
    }
    return { success: false, error: "Update failed. Please try again." }
  }
}

const AddDelegateSchema = z.object({
  fullName: z.string().trim().min(2, "Enter their name."),
  email: z.string().trim().toLowerCase().email("Enter a valid email."),
  whatsapp: z.string().trim().min(7, "Enter a valid phone number."),
  rollNumber: z.string().trim().max(40).optional(),
  institution: z.string().trim().max(200).optional(),
  isDtu: z.boolean(),
  pref1CommitteeId: z.string().optional(),
  pref1Portfolio: z.string().trim().max(120).optional(),
  pref1PortfolioId: z.string().optional(),
})

// On-the-spot registration at the desk. Staff add the person whatever the public
// registration switch says, because the switch is about the website.
export async function addDelegate(
  input: z.input<typeof AddDelegateSchema>,
): Promise<{ success: true; id: string; emailed: boolean } | { success: false; error: string }> {
  const session = await requireStaff()
  const parsed = AddDelegateSchema.safeParse(input)
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check the details." }
  const v = parsed.data

  const event = await getActiveEvent()
  if (!event) return { success: false, error: "Start an event in Setup first." }
  const intra = (await getEventCapabilities()).intra
  if (intra && !v.rollNumber) return { success: false, error: "Enter their DTU roll number." }
  const isDtu = intra || v.isDtu
  const institution = isDtu ? DTU_INSTITUTION : v.institution
  if (!institution || institution.length < 2) return { success: false, error: "Enter their college." }

  const committeeId = v.pref1CommitteeId || null
  let seat: { id: string; name: string } | null = null
  if (committeeId) {
    const ok = await prisma.committee.findFirst({ where: { id: committeeId, eventId: event.id }, select: { id: true } })
    if (!ok) return { success: false, error: "That committee is not part of this event." }
    if (v.pref1PortfolioId) {
      seat = await prisma.portfolio.findFirst({
        where: { id: v.pref1PortfolioId, committeeId, status: "AVAILABLE" },
        select: { id: true, name: true },
      })
      if (!seat) return { success: false, error: "That seat was just taken. Pick another." }
    }
  }

  try {
    const delegate = await prisma.delegate.create({
      data: {
        eventId: event.id,
        fullName: v.fullName,
        email: v.email,
        whatsapp: v.whatsapp,
        institution,
        isDtu,
        rollNumber: v.rollNumber || null,
        source: "MANUAL",
        sourceNote: `Added by ${session.user?.email ?? "staff"}`,
        pref1CommitteeId: committeeId,
        pref1Portfolio: seat?.name ?? (committeeId ? v.pref1Portfolio || null : null),
        pref1PortfolioId: seat?.id ?? null,
        status: "REGISTERED",
      },
      select: { id: true, fullName: true },
    })
    await audit(session.user?.email ?? "unknown", "delegate.create", "Delegate", delegate.id, {
      summary: `Added ${delegate.fullName} by hand.`,
    })
    let emailed = true
    try {
      await sendRegistrationEmails(delegate.id)
    } catch (err) {
      emailed = false
      console.error(`[addDelegate] registration emails failed for delegate ${delegate.id}:`, err)
    }
    revalidatePath("/admin/registrations")
    revalidatePath("/admin/allotment")
    return { success: true, id: delegate.id, emailed }
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && (err as { code: unknown }).code === "P2002") {
      return { success: false, error: "Someone with this email is already registered for this event." }
    }
    return { success: false, error: "Could not add them. Please try again." }
  }
}

export async function markPaidOffline(
  delegateId: string,
  expectedProofAt?: string | null,
): Promise<{ success: boolean; error?: string; delegate?: SerializedDelegate }> {
  const session = await requireAdmin()
  try {
    await prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({
        where: { delegateId },
        select: { status: true },
      })
      if (!payment || !["PENDING", "SENT", "FAILED"].includes(payment.status)) {
        throw new Error("PAYMENT_NOT_PAYABLE")
      }
      const claimed = await tx.payment.updateMany({
        where: {
          delegateId,
          status: { in: ["PENDING", "SENT", "FAILED"] },
          ...(expectedProofAt !== undefined ? { proofSubmittedAt: expectedProofAt ? new Date(expectedProofAt) : null } : {}),
        },
        data: { status: "OFFLINE", confirmedAt: new Date(), method: "upi_manual" },
      })
      if (claimed.count !== 1) throw new Error("PAYMENT_RACE")
      const confirmed = await tx.delegate.updateMany({
        where: { id: delegateId, status: { in: ["ALLOTTED", "PAYMENT_SENT"] } },
        data: { status: "CONFIRMED" },
      })
      if (confirmed.count !== 1) throw new Error("DELEGATE_NOT_CONFIRMABLE")
    })
    await audit(session.user?.email ?? "unknown", "delegate.markPaidOffline", "Delegate", delegateId)
    await syncSheetForDelegate(delegateId)
    try {
      await sendPaymentConfirmed(delegateId)
    } catch {
      // email failure must not surface to the admin
    }
    return { success: true, delegate: await reloadDelegate(delegateId) }
  } catch (error) {
    if (error instanceof Error && /PAYMENT|DELEGATE/.test(error.message)) {
      return { success: false, error: "This payment changed while you were viewing it. Refresh before confirming." }
    }
    return { success: false, error: "Failed to mark as paid. Please try again." }
  }
}

// Comp: no fee expected (sponsored/EB courtesy). Payment row → COMPED, delegate → CONFIRMED.
export async function compDelegate(
  delegateId: string,
): Promise<{ success: boolean; error?: string; delegate?: SerializedDelegate }> {
  const session = await requireAdmin()
  try {
    await prisma.$transaction(async (tx) => {
      const delegate = await tx.delegate.findUnique({
        where: { id: delegateId },
        select: {
          status: true,
          allotment: { select: { id: true } },
          payment: { select: { status: true } },
        },
      })
      if (!delegate?.allotment) throw new Error("ALLOTMENT_REQUIRED")
      if (delegate.status === "CANCELLED" || delegate.status === "CONFIRMED") {
        throw new Error("DELEGATE_NOT_CONFIRMABLE")
      }
      if (delegate.payment && ["PAID", "OFFLINE", "COMPED"].includes(delegate.payment.status)) {
        throw new Error("PAYMENT_ALREADY_FINAL")
      }
      if (delegate.payment) {
        const claimed = await tx.payment.updateMany({
          where: { delegateId, status: { in: ["PENDING", "SENT", "FAILED"] } },
          data: { status: "COMPED", confirmedAt: new Date(), method: "comp" },
        })
        if (claimed.count !== 1) throw new Error("PAYMENT_RACE")
      } else {
        await tx.payment.create({
          data: {
            delegateId,
            provider: "comp",
            amountInr: 0,
            status: "COMPED",
            confirmedAt: new Date(),
            method: "comp",
          },
        })
      }
      const confirmed = await tx.delegate.updateMany({
        where: { id: delegateId, status: { in: ["ALLOTTED", "PAYMENT_SENT"] } },
        data: { status: "CONFIRMED" },
      })
      if (confirmed.count !== 1) throw new Error("DELEGATE_NOT_CONFIRMABLE")
    })
    await audit(session.user?.email ?? "unknown", "delegate.comp", "Delegate", delegateId)
    await syncSheetForDelegate(delegateId)
    try {
      await sendPaymentConfirmed(delegateId)
    } catch {
      // best-effort
    }
    return { success: true, delegate: await reloadDelegate(delegateId) }
  } catch (error) {
    if (error instanceof Error && error.message === "ALLOTMENT_REQUIRED") {
      return { success: false, error: "Allot a portfolio before marking this delegate as complimentary." }
    }
    if (error instanceof Error && /PAYMENT|DELEGATE/.test(error.message)) {
      return { success: false, error: "This delegate or payment has already moved to another state. Refresh first." }
    }
    return { success: false, error: "Failed to comp. Please try again." }
  }
}

// Cancel: frees any allotted portfolio, drops unpaid payment rows, delegate → CANCELLED.
export async function cancelDelegate(
  delegateId: string,
): Promise<{ success: boolean; error?: string; delegate?: SerializedDelegate }> {
  const session = await requireAdmin()
  try {
    const freedCell = await prisma.$transaction(async (tx) => {
      const delegate = await tx.delegate.findUnique({
        where: { id: delegateId },
        select: { status: true, payment: { select: { status: true } } },
      })
      if (!delegate) throw new Error("DELEGATE_NOT_FOUND")
      // Refuse only when money has actually settled. This used to refuse every
      // CONFIRMED delegate, but in a free event allotment confirms a delegate on the
      // spot with no payment at all, so nobody allotted could be removed without
      // first revoking the allotment and then cancelling. A settled payment is what
      // genuinely needs the separate refund process; a confirmed place alone is not.
      if (delegate.payment && ["PAID", "OFFLINE", "COMPED"].includes(delegate.payment.status)) {
        throw new Error("CONFIRMED_CANNOT_CANCEL")
      }
      if (delegate.payment?.status === "SENT") {
        throw new Error("LIVE_PAYMENT_LINK")
      }
      const allotment = await tx.allotment.findUnique({
        where: { delegateId },
        include: { portfolio: { include: { committee: { select: { name: true } } } } },
      })
      if (allotment) {
        await tx.allotment.delete({ where: { id: allotment.id } })
        await tx.portfolio.update({
          where: { id: allotment.portfolioId },
          data: { status: "AVAILABLE" },
        })
      }
      await tx.payment.deleteMany({
        where: { delegateId, status: { in: ["PENDING", "SENT", "FAILED"] } },
      })
      await tx.delegate.update({ where: { id: delegateId }, data: { status: "CANCELLED" } })
      return allotment
        ? { committee: allotment.portfolio.committee.name, portfolio: allotment.portfolio.name }
        : null
    })
    await audit(session.user?.email ?? "unknown", "delegate.cancel", "Delegate", delegateId)
    if (freedCell) {
      await syncSheetCell({ ...freedCell, state: "available" })
    }
    return { success: true, delegate: await reloadDelegate(delegateId) }
  } catch (error) {
    if (error instanceof Error && error.message === "CONFIRMED_CANNOT_CANCEL") {
      return { success: false, error: "This delegate has a settled payment, so removing them needs the refund process first." }
    }
    if (error instanceof Error && error.message === "LIVE_PAYMENT_LINK") {
      return { success: false, error: "This delegate has a live payment link. Disable that link before cancelling the registration." }
    }
    return { success: false, error: "Failed to cancel. Please try again." }
  }
}

export async function waitlistDelegate(
  delegateId: string,
  waitlisted: boolean,
): Promise<{ success: boolean; error?: string; delegate?: SerializedDelegate }> {
  const session = await requireStaff()
  try {
    const result = await prisma.delegate.updateMany({
      where: { id: delegateId, status: waitlisted ? "REGISTERED" : "WAITLISTED" },
      data: { status: waitlisted ? "WAITLISTED" : "REGISTERED" },
    })
    if (result.count === 0) {
      return { success: false, error: "Only unallotted delegates can be (un)waitlisted." }
    }
    await audit(
      session.user?.email ?? "unknown",
      waitlisted ? "delegate.waitlist" : "delegate.unwaitlist",
      "Delegate",
      delegateId,
    )
    return { success: true, delegate: await reloadDelegate(delegateId) }
  } catch {
    return { success: false, error: "Failed to update waitlist status." }
  }
}

// Recovers delegates stuck in ALLOTTED (fee/provider misconfig at allotment time).
export async function regeneratePaymentLink(
  delegateId: string,
): Promise<{ success: boolean; error?: string; warning?: string; delegate?: SerializedDelegate }> {
  const session = await requireStaff()
  // The button is only shown for a paid event; this is the guard.
  if (!(await getEventCapabilities()).payments) return { success: false, error: "This event is free, so there is nothing to charge." }
  try {
    const delegate = await prisma.delegate.findUniqueOrThrow({
      where: { id: delegateId },
      select: {
        publicToken: true,
        email: true,
        isDtu: true,
        status: true,
        allotment: { include: { portfolio: { include: { committee: true } } } },
        payment: true,
      },
    })
    if (!delegate.allotment) return { success: false, error: "Delegate has no allotment." }
    if (delegate.status === "CONFIRMED" || (delegate.payment && ["PAID", "OFFLINE", "COMPED"].includes(delegate.payment.status))) {
      return { success: false, error: "Payment already confirmed." }
    }
    if (delegate.payment?.proofSubmittedAt) {
      return { success: false, error: "A receipt is awaiting review. Verify it before sending another payment request." }
    }

    let amountInr = delegate.payment?.amountInr
    if (amountInr == null) {
      const fee = await prisma.fee.findFirst({
        where: {
          committeeType: delegate.allotment.portfolio.committee.type,
          isDtu: delegate.isDtu,
        },
      })
      if (!fee) return { success: false, error: "No matching fee configured, add one in Config → Fees." }
      amountInr = fee.amountInr
    }

    if (delegate.payment?.provider === "razorpay" && delegate.payment.razorpayOrderId &&
        !(await new RazorpayProvider().cancelUnpaidLink(delegate.payment.razorpayOrderId))) {
      return { success: false, error: "Razorpay could not cancel the previous request. Check its payment status first." }
    }

    const provider = await getActiveProvider()
    const { link, orderId } = await provider.createPaymentLink({
      delegateId,
      publicToken: delegate.publicToken,
      amountInr,
      email: delegate.email,
    })
    const content = await import("@/lib/settings").then((m) => m.getContent())
    const data = {
      provider: content.paymentProvider,
      amountInr,
      status: "SENT" as const,
      paymentLink: link,
      razorpayOrderId: orderId ?? null,
    }
    try {
      await prisma.$transaction(async (tx) => {
        if (delegate.payment) {
          const updated = await tx.payment.updateMany({
            where: {
              id: delegate.payment.id, razorpayOrderId: delegate.payment.razorpayOrderId,
              proofSubmittedAt: null, status: { in: ["PENDING", "SENT", "FAILED"] },
            },
            data,
          })
          if (!updated.count) throw new Error("PAYMENT_CHANGED")
        } else {
          await tx.payment.create({ data: { delegateId, ...data } })
        }
        const updated = await tx.delegate.updateMany({
          where: {
            id: delegateId, publicToken: delegate.publicToken, status: delegate.status,
            allotment: { id: delegate.allotment!.id },
          },
          data: { status: "PAYMENT_SENT" },
        })
        if (!updated.count) throw new Error("ALLOTMENT_CHANGED")
      })
    } catch {
      if (orderId) await new RazorpayProvider().cancelUnpaidLink(orderId).catch(console.error)
      return { success: false, error: "The payment or allotment changed. Refresh before creating a new link." }
    }
    await audit(session.user?.email ?? "unknown", "delegate.regeneratePaymentLink", "Delegate", delegateId)
    const updated = await reloadDelegate(delegateId)
    // A draft keeps the link until it is emailed from Allotment. A released
    // allotment gets the new link now: pressing this is a deliberate resend.
    if (!delegate.allotment.emailSentAt) return { success: true, delegate: updated }
    try {
      await sendAllotmentEmail(delegateId, { force: true })
    } catch {
      return {
        success: true,
        warning: "The new link was saved, but the email failed. Copy the link from this drawer.",
        delegate: updated,
      }
    }
    return { success: true, delegate: updated }
  } catch {
    return { success: false, error: "Failed to regenerate payment link." }
  }
}

// The delegate drawer opened from somewhere other than this list (Allotment).
export async function getDelegateForDrawer(delegateId: string): Promise<SerializedDelegate | null> {
  await requireStaff()
  const d = await prisma.delegate.findUnique({ where: { id: delegateId }, include: delegateInclude })
  return d ? serializeDelegate(d) : null
}

export async function getDelegatePaymentProof(delegateId: string) {
  const session = await requireStaff()
  const payment = await prisma.payment.findUnique({
    where: { delegateId },
    select: { id: true, proofKey: true, proofSubmittedAt: true, proofReference: true },
  })
  return {
    canVerify: (session.user as { role?: string } | undefined)?.role === "ADMIN",
    proof: payment?.proofKey?.startsWith(`payment-proofs/${payment.id}/`) && payment.proofSubmittedAt
      ? {
          submittedAt: payment.proofSubmittedAt.toISOString(),
          reference: payment.proofReference,
          isImage: /\.(?:png|jpg)$/i.test(payment.proofKey),
        }
      : null,
  }
}

// Fetched when the drawer opens rather than joined onto every table row.
export async function getDelegateEmailLogs(delegateId: string): Promise<EmailLogEntry[]> {
  await requireStaff()
  const logs = await prisma.emailLog.findMany({
    where: { delegateId },
    orderBy: { sentAt: "desc" },
    take: 50,
    select: { id: true, template: true, toEmail: true, status: true, error: true, sentAt: true },
  })
  return logs.map((l) => ({ ...l, sentAt: l.sentAt.toISOString() }))
}

// Retry a failed notice from the dashboard. Builds it from the delegate's
// current seat and address (the old log's address may since have been fixed,
// which used to make this send nothing and still report success).
export async function resendEmail(
  logId: string,
): Promise<{ success: boolean; error?: string }> {
  const session = await requireStaff()
  try {
    const log = await prisma.emailLog.findUniqueOrThrow({ where: { id: logId } })
    const notice = noticeForTemplate(log.template)
    if (!notice || !log.delegateId) throw new Error("This one can't be sent again from here.")
    await sendDelegateNotice(log.delegateId, notice, log.toEmail)
    await audit(session.user?.email ?? "unknown", "email.resend", "EmailLog", logId, { notice })
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "It did not send." }
  }
}

// From the delegate's record: send them the current version of one notice now.
export async function sendNoticeNow(
  delegateId: string,
  notice: DelegateNotice,
): Promise<{ success: boolean; error?: string }> {
  const session = await requireStaff()
  try {
    await sendDelegateNotice(delegateId, notice)
    await audit(session.user?.email ?? "unknown", "email.notice", "Delegate", delegateId, { notice })
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "It did not send." }
  }
}

// ---- Follow-up log ----

const CONTACT_OUTCOMES = new Set([
  "CALLED_REACHED", "CALLED_NO_ANSWER", "CALLED_BUSY", "WRONG_NUMBER",
  "WHATSAPP_SENT", "EMAIL_SENT", "PROMISED_TO_PAY", "NOT_INTERESTED", "NOTE",
])

export interface ContactEntry {
  id: string
  outcome: string
  note: string | null
  followUpAt: string | null
  createdBy: string
  createdAt: string
}

export async function getDelegateContacts(delegateId: string): Promise<ContactEntry[]> {
  await requireStaff()
  const rows = await prisma.delegateContact.findMany({
    where: { delegateId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, outcome: true, note: true, followUpAt: true, createdBy: true, createdAt: true },
  })
  return rows.map((r) => ({
    ...r,
    followUpAt: r.followUpAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }))
}

// Log one attempt to reach a delegate.
//
// The entry and the delegate's lastContactedAt / nextFollowUpAt are written in one
// transaction, because Registrations filters on those two columns. If they could
// drift from the log, "follow-up due" would list people already called back.
//
// The latest attempt decides what happens next: a call logged without a
// follow-up date clears the pending one, since whoever made it has dealt with it.
// A plain NOTE is not an attempt, so it neither counts as contact nor clears a
// follow-up, unless it sets a new date itself.
//
// followUpAt arrives as a full ISO timestamp built in the browser. A bare
// datetime-local value would be read in the server's zone (UTC on the box) and
// land five and a half hours off for a secretariat working in IST.
export async function logContact(
  delegateId: string,
  input: { outcome: string; note?: string; followUpAt?: string | null },
): Promise<{ success: boolean; error?: string; entries?: ContactEntry[] }> {
  const session = await requireStaff()
  if (!CONTACT_OUTCOMES.has(input.outcome)) return { success: false, error: "Choose what happened." }

  const note = (input.note ?? "").trim()
  if (note.length > 1000) return { success: false, error: "Keep the note under 1000 characters." }
  if (input.outcome === "NOTE" && !note) return { success: false, error: "Write the note before saving it." }

  let followUpAt: Date | null = null
  if (input.followUpAt) {
    followUpAt = new Date(input.followUpAt)
    if (Number.isNaN(followUpAt.getTime())) return { success: false, error: "That follow-up time is not valid." }
  }

  const isAttempt = input.outcome !== "NOTE"
  const now = new Date()
  try {
    await prisma.$transaction(async (tx) => {
      const exists = await tx.delegate.findUnique({ where: { id: delegateId }, select: { id: true } })
      if (!exists) throw new Error("DELEGATE_NOT_FOUND")
      await tx.delegateContact.create({
        data: {
          delegateId,
          outcome: input.outcome as never,
          note: note || null,
          followUpAt,
          createdBy: session.user?.email ?? "unknown",
        },
      })
      await tx.delegate.update({
        where: { id: delegateId },
        data: isAttempt
          ? { lastContactedAt: now, nextFollowUpAt: followUpAt }
          : followUpAt
            ? { nextFollowUpAt: followUpAt }
            : {},
      })
    })
  } catch (error) {
    if (error instanceof Error && error.message === "DELEGATE_NOT_FOUND") {
      return { success: false, error: "That delegate no longer exists." }
    }
    return { success: false, error: "Could not save the log entry. Please try again." }
  }
  return { success: true, entries: await getDelegateContacts(delegateId) }
}
