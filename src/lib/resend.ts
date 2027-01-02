import type React from "react"
import { createHash } from "node:crypto"
import { Resend } from "resend"
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2"
import { render } from "@react-email/components"
import { prisma } from "@/lib/prisma"
import { getContent } from "@/lib/settings"
import { STRINGS } from "@/content/strings"
import { APP_URL } from "@/lib/app-url"
import { RegistrationReceivedEmail } from "@/emails/registration-received"
import { AllotmentEmail } from "@/emails/allotment"
import { CoDelegateRegisteredEmail } from "@/emails/co-delegate-registered"
import { PaymentConfirmedEmail } from "@/emails/payment-confirmed"
import { PaymentReminderEmail } from "@/emails/payment-reminder"
import { BlogApprovedEmail } from "@/emails/blog-approved"
import { BlogChangesRequestedEmail } from "@/emails/blog-changes-requested"
import { BlogRejectedEmail } from "@/emails/blog-rejected"
import { StaffInviteEmail } from "@/emails/staff-invite"
import { MagicLinkEmail } from "@/emails/magic-link"
import { RecruitmentSelectedEmail } from "@/emails/recruitment-selected"
import { MailerEmail } from "@/emails/mailer"
import { parseCycleConfig } from "@/lib/schemas/recruitment"
import { MAGIC_LINK_MAX_AGE_MIN } from "@/lib/magic-link"
import { deriveEventState } from "@/lib/event-state"
import { publicPaymentLink } from "@/lib/payments/public-link"
import { normalizeEmail } from "@/lib/intake"
import { recruitmentRecipientEmails } from "@/lib/recruitment/recipient-emails"

export { recruitmentRecipientEmails } from "@/lib/recruitment/recipient-emails"

let resendClient: Resend | undefined
function getResend(): Resend {
  return (resendClient ??= new Resend(process.env.AUTH_RESEND_KEY))
}
const FROM = process.env.EMAIL_FROM ?? "noreply@deltechmun.in"
const STAGING_RECIPIENTS = [...new Set((process.env.EMAIL_REDIRECT_TO ?? "").split(",").map((email) => email.trim().toLowerCase()).filter(Boolean))]

// Which provider carries the mail. Resend until the AWS cutover proves SES, so
// rolling back is one environment variable. SES credentials come from the SDK's
// default chain (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY).
const TRANSPORT = process.env.EMAIL_TRANSPORT === "ses" ? "ses" : "resend"
// Read by the mailer to size its daily cap to the provider actually in use.
export const EMAIL_TRANSPORT_NAME = TRANSPORT
// Every SES send is tagged with this configuration set, which is what turns on
// the account suppression list for bounces and complaints, keeps reputation
// metrics, and publishes bounce/complaint/reject events to SNS so a bad address
// is noticed rather than retried forever.
const SES_CONFIGURATION_SET = process.env.SES_CONFIGURATION_SET?.trim()
let sesClient: SESv2Client | undefined
function getSes(): SESv2Client {
  return (sesClient ??= new SESv2Client({ region: process.env.SES_REGION ?? "ap-south-1" }))
}

// Resend dedupes a repeated idempotency key for 24 hours. SES has no such thing,
// so the same window is enforced against our own log.
// ponytail: check-then-send, so two truly simultaneous sends can both go out;
// claim a unique row first if that ever happens in practice.
async function sentRecently(template: string, toEmail: string): Promise<boolean> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const hit = await prisma.emailLog.findFirst({
    where: { template, toEmail, status: { in: ["SENT", "DELIVERED"] }, sentAt: { gte: since } },
    select: { id: true },
  })
  return !!hit
}

async function deliver(
  to: string[],
  subject: string,
  reactElement: React.ReactElement,
  idempotencyKey?: string,
  headers?: Record<string, string>,
): Promise<{ error?: string; messageId?: string }> {
  if (TRANSPORT === "resend") {
    const { data, error } = await getResend().emails.send(
      {
        from: FROM,
        to,
        subject,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        react: reactElement as any,
        ...(headers ? { headers } : {}),
      },
      idempotencyKey ? { idempotencyKey } : undefined,
    )
    return error ? { error: error.message } : { messageId: data?.id }
  }
  const [html, text] = await Promise.all([render(reactElement), render(reactElement, { plainText: true })])
  const sent = await getSes().send(
    new SendEmailCommand({
      FromEmailAddress: FROM,
      Destination: { ToAddresses: to },
      ...(SES_CONFIGURATION_SET ? { ConfigurationSetName: SES_CONFIGURATION_SET } : {}),
      Content: {
        Simple: {
          Subject: { Data: subject, Charset: "UTF-8" },
          Body: { Html: { Data: html, Charset: "UTF-8" }, Text: { Data: text, Charset: "UTF-8" } },
          ...(headers ? { Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })) } : {}),
        },
      },
    }),
  )
  return { messageId: sent.MessageId }
}


// ---------------------------------------------------------------------------
// Core send + log helper
// ---------------------------------------------------------------------------

async function loggedSend({
  delegateId,
  template,
  toEmail,
  subject,
  reactElement,
  idempotencyKey,
  headers,
}: {
  delegateId?: string
  template: string
  toEmail: string
  subject: string
  reactElement: React.ReactElement
  idempotencyKey?: string
  headers?: Record<string, string>
}): Promise<string | undefined> {
  if (idempotencyKey && TRANSPORT === "ses" && (await sentRecently(template, toEmail))) return undefined

  let status = "SENT"
  let error: string | undefined
  let messageId: string | undefined

  try {
    if (process.env.APP_ENV === "staging" && !STAGING_RECIPIENTS.length) {
      throw new Error("Configure a staging email destination before sending mail.")
    }
    const recipients = STAGING_RECIPIENTS.length ? STAGING_RECIPIENTS : [toEmail]
    const deliveredSubject = STAGING_RECIPIENTS.length ? `[STAGING → ${toEmail}] ${subject}` : subject
    const result = await deliver(recipients, deliveredSubject, reactElement, idempotencyKey, headers)
    if (result.error) {
      status = "FAILED"
      error = result.error
    }
    messageId = result.messageId
  } catch (err) {
    status = "FAILED"
    error = err instanceof Error ? err.message : String(err)
  }

  // The provider's id lets later events (delivered, bounced, spam) land on this
  // row. A failure to write the log after a successful send is only a missing
  // log: the email went, so it must not be reported as failed and sent again.
  try {
    await prisma.emailLog.create({
      data: { delegateId, template, toEmail, status, error, providerMessageId: messageId },
    })
  } catch (logErr) {
    console.error("[email] sent but not logged", template, toEmail, logErr instanceof Error ? logErr.message : logErr)
  }

  if (status === "FAILED") {
    throw new Error(`Email send failed [${template}→${toEmail}]: ${error}`)
  }
  return messageId
}

// ---------------------------------------------------------------------------
// Per-template helpers (each fetches its own data from delegateId)
// ---------------------------------------------------------------------------

export async function sendRegistrationReceived(delegateId: string): Promise<void> {
  const delegate = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: { fullName: true, email: true, publicToken: true },
  })
  const content = await getContent()
  const paymentsEnabled = deriveEventState(content).paymentsRequired

  await loggedSend({
    delegateId,
    template: "registration-received",
    toEmail: delegate.email,
    subject: STRINGS.email.subjects.registrationReceived,
    reactElement: RegistrationReceivedEmail({
      fullName: delegate.fullName,
      email: delegate.email,
      eventName: content.activeEventName || content.landingHero.title,
      paymentsEnabled,
      statusUrl: `${APP_URL}/status/${delegate.publicToken}`,
    }),
  })
}

/**
 * Co-delegates are real participants but did not submit the form, so they get their
 * own template, and deliberately never the primary's `statusUrl`. That token is a
 * bearer credential for /status/<token> AND /pay/<token>; the primary did not consent
 * to sharing a payment surface.
 */
export async function sendCoDelegateRegistered(delegateId: string): Promise<void> {
  const delegate = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: {
      fullName: true,
      email: true,
      pref1CommitteeId: true,
      coDelegate: { select: { fullName: true, email: true } },
    },
  })

  if (!delegate.coDelegate) return

  // Delegate.pref1CommitteeId is a plain column, not a Prisma relation.
  const committee = delegate.pref1CommitteeId
    ? await prisma.committee.findUnique({
        where: { id: delegate.pref1CommitteeId },
        select: { name: true },
      })
    : null

  const content = await getContent()
  const paymentsEnabled = deriveEventState(content).paymentsRequired

  await loggedSend({
    delegateId,
    template: "co-delegate-registered",
    toEmail: delegate.coDelegate.email,
    subject: STRINGS.email.subjects.coDelegateRegistered,
    reactElement: CoDelegateRegisteredEmail({
      coDelegateName: delegate.coDelegate.fullName,
      primaryDelegateName: delegate.fullName,
      primaryDelegateEmail: delegate.email,
      eventName: content.activeEventName || content.landingHero.title,
      committeeName: committee?.name ?? null,
      paymentsEnabled,
    }),
  })
}

/**
 * Fan-out for every registration entry point. Both sends are attempted regardless of
 * the other's outcome; failures are aggregated so the caller can log once.
 */
export async function sendRegistrationEmails(delegateId: string): Promise<void> {
  const results = await Promise.allSettled([
    sendRegistrationReceived(delegateId),
    sendCoDelegateRegistered(delegateId),
  ])

  const reasons = results
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)))

  if (reasons.length > 0) {
    throw new Error(`Registration emails failed for ${delegateId}: ${reasons.join(" | ")}`)
  }
}

// `force` is what the resend button passes. Without it this is a no-op once the
// allotment email has already gone out.
//
// Allotment.emailSentAt was written but never read, EmailLog has no unique
// constraint, and this template passes no idempotency key, so nothing stopped the
// same delegate being told twice. Allotment is the one email people act on, so a
// duplicate reads as a changed allotment.
// A double delegation is two people on one seat, and both need the allotment,
// the payment mails and the group link. The main delegate's send decides the
// outcome; the partner's is logged like any other, so a failure shows up under
// Failed emails and Resend there goes to them alone.
interface Recipient {
  name: string
  email: string
  partner?: string
  primary: boolean
}

export function seatHolders(d: { fullName: string; email: string; coDelegate: { fullName: string; email: string } | null }): Recipient[] {
  const out: Recipient[] = [{ name: d.fullName, email: d.email, partner: d.coDelegate?.fullName, primary: true }]
  const co = d.coDelegate
  if (co && co.email.trim().toLowerCase() !== d.email.trim().toLowerCase()) {
    out.push({ name: co.fullName, email: co.email, partner: d.fullName, primary: false })
  }
  return out
}

export async function sendToSeatHolders(
  recipients: Recipient[],
  onlyTo: string | undefined,
  send: (r: Recipient) => Promise<unknown>,
): Promise<void> {
  const only = onlyTo?.trim().toLowerCase()
  for (const r of recipients) {
    if (only && r.email.trim().toLowerCase() !== only) continue
    if (r.primary || only) await send(r)
    else await send(r).catch(() => {})
  }
}

export async function sendAllotmentEmail(
  delegateId: string,
  { force = false, onlyTo }: { force?: boolean; onlyTo?: string } = {},
): Promise<void> {
  const delegate = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: {
      fullName: true,
      status: true,
      email: true,
      publicToken: true,
      needsAccommodation: true,
      coDelegate: { select: { fullName: true, email: true } },
      allotment: {
        include: {
          portfolio: { include: { committee: true } },
        },
      },
      payment: { select: { amountInr: true, paymentLink: true, status: true, proofSubmittedAt: true } },
    },
  })

  if (!delegate.allotment) {
    throw new Error(`Delegate ${delegateId} has no allotment record`)
  }

  if (delegate.allotment.emailSentAt && !force) return
  // A forced send is a deliberate resend of an allotment already released. A
  // draft must go through emailAllotments, which makes the pay link first;
  // resending a stale log row for a re-allotted draft would skip that.
  if (force && !delegate.allotment.emailSentAt) {
    throw new Error("This allotment is still a draft. Email it from the Allotment page.")
  }

  const committee = delegate.allotment.portfolio.committee
  const portfolio = delegate.allotment.portfolio
  const content = await getContent()

  const subject = STRINGS.email.subjects.allotmentSent
    .replace("{committee}", committee.name)
    .replace("{portfolio}", portfolio.name)

  const paymentsEnabled = deriveEventState(content).paymentsRequired
  const canPay = delegate.status !== "CONFIRMED" && delegate.payment &&
    !["PAID", "OFFLINE", "COMPED"].includes(delegate.payment.status) && !delegate.payment.proofSubmittedAt
  const payLink = canPay ? publicPaymentLink(delegate.publicToken) : undefined

  await sendToSeatHolders(seatHolders(delegate), onlyTo, (r) =>
    loggedSend({
      delegateId,
      template: "allotment",
      toEmail: r.email,
      subject,
      reactElement: AllotmentEmail({
        eventName: content.activeEventName || content.landingHero.title,
        fullName: r.name,
        partnerName: r.partner,
        committeeName: committee.name,
        portfolioName: portfolio.name,
        agenda: committee.agenda ?? null,
        amountInr: delegate.payment?.amountInr,
        payLink: paymentsEnabled ? payLink : undefined,
        paymentsEnabled,
        needsAccommodation: delegate.needsAccommodation,
        accommodationNote: content.accommodationNote,
        conferenceDates: content.conferenceDates,
        venue: content.venue,
        paymentDeadline: content.paymentDeadline,
        paymentProofUrl: canPay ? content.paymentProofUrl : "",
        refundPolicy: content.refundPolicy,
        contactEmail: content.secretariatEmail,
        contacts: content.queryContacts,
        // Their own page: allotment, payment state, and the check-in QR the desk
        // scans on the day. The QR lives there rather than in the email because
        // mail clients strip inline SVG, and a broken QR at the door is worse than
        // a link to a working one. The page and its QR are the main delegate's,
        // so the partner is not sent it.
        statusUrl: r.primary ? `${APP_URL}/status/${delegate.publicToken}` : undefined,
        // Groups are for delegates who have a confirmed seat. On a paid event that
        // is after payment, so the links go in the payment-confirmed mail instead.
        whatsappCommunityUrl: paymentsEnabled ? undefined : content.whatsappCommunityUrl,
        groupUrl: paymentsEnabled ? undefined : committee.groupLink ?? undefined,
      }),
    }),
  )

  await prisma.allotment.update({
    where: { delegateId },
    data: { emailSentAt: new Date() },
  })
}

export async function sendPaymentConfirmed(delegateId: string, onlyTo?: string): Promise<void> {
  const delegate = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: {
      fullName: true,
      email: true,
      coDelegate: { select: { fullName: true, email: true } },
      allotment: {
        include: { portfolio: { include: { committee: true } } },
      },
      payment: { select: { amountInr: true, confirmedAt: true } },
    },
  })

  if (!delegate.allotment || !delegate.payment) return

  const committee = delegate.allotment.portfolio.committee
  const portfolio = delegate.allotment.portfolio
  const payment = delegate.payment
  const content = await getContent()

  await sendToSeatHolders(seatHolders(delegate), onlyTo, (r) =>
    loggedSend({
      delegateId,
      template: "payment-confirmed",
      toEmail: r.email,
      subject: STRINGS.email.subjects.paymentConfirmed,
      reactElement: PaymentConfirmedEmail({
        eventName: content.activeEventName || content.landingHero.title,
        fullName: r.name,
        partnerName: r.partner,
        committeeName: committee.name,
        portfolioName: portfolio.name,
        amountInr: payment.amountInr,
        confirmedAt: payment.confirmedAt ?? new Date(),
        whatsappCommunityUrl: content.whatsappCommunityUrl,
        groupUrl: committee.groupLink ?? undefined,
        contactEmail: content.secretariatEmail,
        contacts: content.queryContacts,
      }),
    }),
  )
}

export async function sendPaymentReminder(delegateId: string, onlyTo?: string): Promise<void> {
  const content = await getContent()
  if (!deriveEventState(content).paymentsRequired) return

  const delegate = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: {
      fullName: true,
      email: true,
      publicToken: true,
      coDelegate: { select: { fullName: true, email: true } },
      allotment: {
        include: { portfolio: { include: { committee: true } } },
      },
      payment: { select: { amountInr: true, paymentLink: true, proofSubmittedAt: true } },
    },
  })

  if (!delegate.allotment || !delegate.payment || delegate.payment.proofSubmittedAt) return

  const committee = delegate.allotment.portfolio.committee
  const portfolio = delegate.allotment.portfolio
  const amountInr = delegate.payment.amountInr
  const payLink = publicPaymentLink(delegate.publicToken)

  await sendToSeatHolders(seatHolders(delegate), onlyTo, (r) =>
    loggedSend({
      delegateId,
      template: "payment-reminder",
      toEmail: r.email,
      subject: STRINGS.email.subjects.paymentReminder,
      reactElement: PaymentReminderEmail({
        fullName: r.name,
        committeeName: committee.name,
        portfolioName: portfolio.name,
        amountInr,
        payLink,
      }),
    }),
  )
}

export async function sendBlogApproved(postId: string): Promise<void> {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: { title: true, slug: true, author: { select: { name: true, email: true } } },
  })

  const subject = STRINGS.email.subjects.blogApproved.replace("{title}", post.title)
  const postUrl = `${APP_URL}/blog/${post.slug}`

  await loggedSend({
    template: "blog-approved",
    toEmail: post.author.email!,
    subject,
    reactElement: BlogApprovedEmail({
      authorName: post.author.name ?? "Author",
      postTitle: post.title,
      postUrl,
    }),
  })
}

export async function sendBlogChangesRequested(postId: string): Promise<void> {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: {
      title: true,
      reviewNote: true,
      author: { select: { name: true, email: true } },
    },
  })

  const subject = STRINGS.email.subjects.blogChangesRequested.replace("{title}", post.title)
  const editUrl = `${APP_URL}/write/${postId}`

  await loggedSend({
    template: "blog-changes-requested",
    toEmail: post.author.email!,
    subject,
    reactElement: BlogChangesRequestedEmail({
      authorName: post.author.name ?? "Author",
      postTitle: post.title,
      reviewNote: post.reviewNote ?? "",
      editUrl,
    }),
  })
}

export async function sendBlogRejected(postId: string): Promise<void> {
  const post = await prisma.post.findUniqueOrThrow({
    where: { id: postId },
    select: {
      title: true,
      reviewNote: true,
      author: { select: { name: true, email: true } },
    },
  })

  await loggedSend({
    template: "blog-rejected",
    toEmail: post.author.email!,
    subject: STRINGS.email.subjects.blogRejected.replace("{title}", post.title),
    reactElement: BlogRejectedEmail({
      authorName: post.author.name ?? "Author",
      postTitle: post.title,
      reviewNote: post.reviewNote ?? "",
    }),
  })
}

// The "you're in" email for one selected candidate.
//
// Deliberately NOT fired by finalisation. The WhatsApp invite usually does not
// exist yet when the decision is recorded, and a result should not wait on a
// link -- so sending is its own action the secretariat runs once, when they are
// ready, over everyone selected.
export const RECRUITMENT_SELECTED_TEMPLATE = "recruitment-selected"

export function recruitmentSelectedTemplate(candidateId: string): string {
  return `${RECRUITMENT_SELECTED_TEMPLATE}:${candidateId}`
}

function recruitmentSelectionDeliveryKey(candidateId: string, email: string): string {
  const digest = createHash("sha256").update(`${candidateId}\u0000${email.toLowerCase()}`).digest("hex")
  return `recruitment-selected-${digest}`
}

export async function sendRecruitmentSelected(candidateId: string, recipientEmail?: string): Promise<void> {
  const candidate = await prisma.recruitmentCandidate.findUniqueOrThrow({
    where: { id: candidateId },
    select: {
      fullName: true,
      email: true,
      result: true,
      societyRole: true,
      formAnswers: true,
      cycle: { select: { name: true, config: true } },
    },
  })

  // Belt and braces: the action filters on this, but a template that can mail
  // "you're in" to a rejected candidate is not one to leave unguarded.
  if (candidate.result !== "SELECTED") {
    throw new Error(`Candidate ${candidateId} is ${candidate.result}, not SELECTED`)
  }

  const selection = parseCycleConfig(candidate.cycle.config).selectionEmail
  const content = await getContent()
  const recipients = recruitmentRecipientEmails(candidate.email, candidate.formAnswers)
  const toEmail = recipientEmail ? normalizeEmail(recipientEmail) : recipients[0]
  if (!toEmail || !recipients.some((email) => email.toLowerCase() === toEmail.toLowerCase())) {
    throw new Error(`Candidate ${candidateId} has no matching valid recipient address`)
  }

  await loggedSend({
    template: recruitmentSelectedTemplate(candidateId),
    toEmail,
    subject: STRINGS.email.subjects.recruitmentSelected,
    idempotencyKey: recruitmentSelectionDeliveryKey(candidateId, toEmail),
    reactElement: RecruitmentSelectedEmail({
      fullName: candidate.fullName,
      cycleName: candidate.cycle.name,
      societyRole: candidate.societyRole,
      whatsappUrl: selection.whatsappUrl,
      note: selection.note,
      contactEmail: content.societyEmail,
      contacts: content.queryContacts,
    }),
  })
}

export async function sendStaffInvite(email: string, role: string): Promise<void> {
  await loggedSend({
    template: "staff-invite",
    toEmail: email,
    subject: "You've been added to the DelTech MUN secretariat",
    reactElement: StaffInviteEmail({ role, signInUrl: `${APP_URL}/signin` }),
  })
}

// Auth.js would otherwise send its own unbranded default for this one, on a
// raw fetch that never touches EmailLog. Routing it through loggedSend puts
// magic links in the admin email log and the failed-email card like the rest.
export async function sendMagicLink(email: string, url: string): Promise<void> {
  await loggedSend({
    template: "magic-link",
    toEmail: email,
    subject: STRINGS.email.subjects.magicLink,
    reactElement: MagicLinkEmail({ url, expiryMinutes: MAGIC_LINK_MAX_AGE_MIN }),
  })
}

// ---------------------------------------------------------------------------
// Sending a delegate's notice now (admin)
// ---------------------------------------------------------------------------
//
// Not a replay of an old email: each builds the notice from the delegate's
// CURRENT seat, link and address. Named for what it sends, so staff are not told
// "send again" for something that is not the same email.

export type DelegateNotice = "registration" | "allotment" | "payment"

// The latest outcome for an address: a bounce or spam complaint means sending
// there again is pointless (and harmful to the sending reputation) until the
// address changes.
export async function addressBlocked(toEmail: string): Promise<"BOUNCED" | "COMPLAINED" | null> {
  const last = await prisma.emailLog.findFirst({
    where: { toEmail: { equals: toEmail.trim(), mode: "insensitive" }, status: { in: ["SENT", "DELIVERED", "BOUNCED", "COMPLAINED", "FAILED"] } },
    orderBy: { sentAt: "desc" },
    select: { status: true },
  })
  return last?.status === "BOUNCED" || last?.status === "COMPLAINED" ? last.status : null
}

export async function sendDelegateNotice(delegateId: string, notice: DelegateNotice, toEmail?: string): Promise<void> {
  const d = await prisma.delegate.findUniqueOrThrow({
    where: { id: delegateId },
    select: {
      email: true,
      coDelegate: { select: { email: true } },
      allotment: { select: { emailSentAt: true } },
      payment: { select: { status: true, paymentLink: true, proofSubmittedAt: true } },
    },
  })
  // The current address of the person meant: the delegate, or their co-delegate.
  const target = toEmail && d.coDelegate?.email.toLowerCase() === toEmail.toLowerCase() ? d.coDelegate.email : d.email
  const blocked = await addressBlocked(target)
  if (blocked) {
    throw new Error(
      blocked === "BOUNCED"
        ? `${target} bounced. Fix the address first.`
        : `${target} marked our email as spam. Reach them another way.`,
    )
  }
  if (notice === "registration") {
    if (target === d.email) await sendRegistrationReceived(delegateId)
    else await sendCoDelegateRegistered(delegateId)
    return
  }
  if (notice === "allotment") {
    if (!d.allotment?.emailSentAt) throw new Error("Their seat is still a draft. Email it from Allotment.")
    await sendAllotmentEmail(delegateId, { force: true, onlyTo: target })
    return
  }
  if (d.payment?.proofSubmittedAt) throw new Error("A receipt is awaiting review.")
  if (!d.payment || !["PENDING", "SENT"].includes(d.payment.status) || !d.payment.paymentLink) {
    throw new Error("They have no payment link waiting.")
  }
  await sendPaymentReminder(delegateId, target)
}

// Which notice a logged template belongs to, for retrying a failure from the
// dashboard. Campaign mail and sign-in links are not retried from here.
export function noticeForTemplate(template: string): DelegateNotice | null {
  if (template === "registration-received" || template === "co-delegate-registered") return "registration"
  if (template === "allotment" || template === "co-delegate-notice") return "allotment"
  if (template === "payment-reminder") return "payment"
  return null
}

// ---------------------------------------------------------------------------
// Mailer
// ---------------------------------------------------------------------------

// One recipient of a campaign from the admin mailer. The queue has already merged
// this person's fields into the text; this lays it out, logs it under the
// campaign, and throws on failure so the queue can mark the recipient FAILED.
//
// Outreach mail carries List-Unsubscribe and List-Unsubscribe-Post. Gmail and
// Yahoo require one-click unsubscribe from bulk senders, and a mail they cannot
// unsubscribe from is a mail they file as spam, which costs every email the site
// sends, sign-in links included.
export async function sendMailerEmail(input: {
  campaignId: string
  toEmail: string
  delegateId?: string
  subject: string
  paragraphs: string[]
  eventName: string
  contactEmail: string
  reason: string
  ctaLabel?: string
  ctaUrl?: string
  unsubscribeUrl?: string
  unsubscribePostUrl?: string
}): Promise<string | undefined> {
  return loggedSend({
    delegateId: input.delegateId,
    template: `mailer:${input.campaignId}`,
    toEmail: input.toEmail,
    subject: input.subject,
    reactElement: MailerEmail({
      eventName: input.eventName,
      subject: input.subject,
      paragraphs: input.paragraphs,
      ctaLabel: input.ctaLabel,
      ctaUrl: input.ctaUrl,
      contactEmail: input.contactEmail,
      reason: input.reason,
      unsubscribeUrl: input.unsubscribeUrl,
    }),
    headers: input.unsubscribePostUrl
      ? {
          "List-Unsubscribe": `<${input.unsubscribePostUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
      : undefined,
  })
}

