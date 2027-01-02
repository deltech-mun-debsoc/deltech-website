"use client"

import { formatDate, formatDateTime } from "@/lib/datetime"
import { useState, useEffect, useCallback, useTransition } from "react"
import Link from "next/link"
import { X, Edit2, CheckCircle, Gift, Clock, Link2, Mail, ChevronDown, Armchair, AlertCircle, Send } from "lucide-react"
import { useRouter } from "next/navigation"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { revokeAllotment } from "../../allotment/actions"
import { draftMailForDelegates } from "../../mailer/actions"
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerClose } from "@/components/ui/drawer"
import { Button, buttonVariants } from "@/components/ui/button"
import { toast } from "sonner"
import { cn } from "@/lib/utils"
import type { SerializedDelegate, EmailLogEntry } from "../_lib/types"
import { stageOf, emailLabel, emailSummary, addressBlockedIn, EMAIL_STATUS } from "../_lib/status"
import { DelegateEditForm } from "./delegate-edit-form"
import {
  markPaidOffline,
  sendNoticeNow,
  compDelegate,
  cancelDelegate,
  waitlistDelegate,
  regeneratePaymentLink,
  getDelegateEmailLogs,
  getDelegateContacts,
  getDelegatePaymentProof,
  logContact,
  type ContactEntry,
} from "../actions"

interface Props {
  delegate: SerializedDelegate | null
  committees: { id: string; name: string }[]
  intra?: boolean
  onClose: () => void
  onUpdated: (updated: SerializedDelegate) => void
}

// What a secretariat member actually does when chasing a delegate. Kept short on
// purpose: a long list slows logging a call to the point that nobody bothers.
const CONTACT_OPTIONS = [
  { value: "CALLED_NO_ANSWER", label: "No answer" },
  { value: "CALLED_REACHED", label: "Spoke to them" },
  { value: "CALLED_BUSY", label: "Busy, call back" },
  { value: "PROMISED_TO_PAY", label: "Promised to pay" },
  { value: "WHATSAPP_SENT", label: "WhatsApp sent" },
  { value: "EMAIL_SENT", label: "Emailed" },
  { value: "WRONG_NUMBER", label: "Wrong number" },
  { value: "NOT_INTERESTED", label: "Not coming" },
  { value: "NOTE", label: "Note" },
] as const

function outcomeLabel(value: string): string {
  return CONTACT_OPTIONS.find((o) => o.value === value)?.label ?? value
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 py-2">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right break-words text-foreground">{children}</span>
    </div>
  )
}

// Collapsed by default unless it holds something that needs attention, so the
// drawer opens on who they are and what to do next, not on every field they gave.
function Section({
  title,
  hint,
  alert,
  defaultOpen = false,
  children,
}: {
  title: string
  hint?: React.ReactNode
  alert?: boolean
  defaultOpen?: boolean
  children: React.ReactNode
}) {
  return (
    <details open={defaultOpen} className="group border-b border-border/60 last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 py-4 [&::-webkit-details-marker]:hidden">
        <span className="font-medium">{title}</span>
        {hint !== undefined && (
          <span className={cn("text-sm", alert ? "font-medium text-destructive" : "text-muted-foreground")}>{hint}</span>
        )}
        <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  )
}

export function DelegateDrawer({ delegate, committees, intra = false, onClose, onUpdated }: Props) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [isPending, startTransition] = useTransition()
  // The notice being confirmed before it is sent (see the top box).
  const [noticeTarget, setNoticeTarget] = useState<"registration" | "allotment" | "payment" | null>(null)
  const [sendingNotice, setSendingNotice] = useState(false)
  const [releaseOpen, setReleaseOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [paymentProof, setPaymentProof] = useState<Awaited<ReturnType<typeof getDelegatePaymentProof>> | null>(null)
  const [proofError, setProofError] = useState(false)
  const [emailLogs, setEmailLogs] = useState<EmailLogEntry[] | null>(null)
  const [contacts, setContacts] = useState<ContactEntry[] | null>(null)
  const [outcome, setOutcome] = useState<string>("CALLED_NO_ANSWER")
  const [contactNote, setContactNote] = useState("")
  const [followUpLocal, setFollowUpLocal] = useState("")
  const [savingContact, setSavingContact] = useState(false)

  const delegateId = delegate?.id ?? null
  const loadLogs = useCallback(() => {
    if (!delegateId) return
    getDelegateEmailLogs(delegateId)
      .then(setEmailLogs)
      .catch(() => setEmailLogs([]))
  }, [delegateId])

  useEffect(() => {
    setEmailLogs(null)
    loadLogs()
  }, [loadLogs])

  useEffect(() => {
    setContacts(null)
    setContactNote("")
    setFollowUpLocal("")
    setEditing(false)
    if (!delegateId) return
    getDelegateContacts(delegateId)
      .then(setContacts)
      .catch(() => setContacts([]))
  }, [delegateId])

  const paymentId = delegate?.payment?.id ?? null
  useEffect(() => {
    setPaymentProof(null)
    setProofError(false)
    if (!delegateId || !paymentId) return
    let active = true
    let requesting = false
    const load = async () => {
      if (requesting) return
      requesting = true
      try {
        const result = await getDelegatePaymentProof(delegateId)
        if (active) {
          setPaymentProof(result)
          setProofError(false)
        }
      } catch {
        if (active) setProofError(true)
      } finally {
        requesting = false
      }
    }
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load()
    }, 12_000)
    window.addEventListener("focus", load)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener("focus", load)
    }
  }, [delegateId, paymentId])

  const saveContact = () => {
    if (!delegateId) return
    setSavingContact(true)
    logContact(delegateId, {
      outcome,
      note: contactNote,
      // Built here, in the browser's own zone, so a time picked in IST is not
      // reinterpreted as UTC on the server.
      followUpAt: followUpLocal ? new Date(followUpLocal).toISOString() : null,
    })
      .then((res) => {
        if (!res.success) {
          toast.error(res.error ?? "Could not save the log entry.")
          return
        }
        setContacts(res.entries ?? [])
        setContactNote("")
        setFollowUpLocal("")
        toast.success("Logged.")
      })
      .finally(() => setSavingContact(false))
  }

  const runAction = (
    fn: () => Promise<{ success: boolean; error?: string; warning?: string; delegate?: SerializedDelegate }>,
    successMsg: string,
    onSuccess?: () => void,
  ) => {
    startTransition(async () => {
      const result = await fn()
      if (result.success && result.delegate) {
        if (result.warning) toast.warning(result.warning, { duration: 10000 })
        else toast.success(successMsg)
        onUpdated(result.delegate)
        onSuccess?.()
      } else {
        toast.error(result.error ?? "Action failed.")
      }
    })
  }

  const confirmNotice = () => {
    if (!noticeTarget || !delegate) return
    setSendingNotice(true)
    sendNoticeNow(delegate.id, noticeTarget)
      .then((res) => {
        if (res.success) {
          toast.success("Sent.")
          setNoticeTarget(null)
        } else toast.error(res.error ?? "It did not send.")
      })
      // A failed attempt is logged too, so the history shows it either way.
      .finally(() => {
        setSendingNotice(false)
        loadLogs()
      })
  }

  const committeeName = (id: string | null) => (id ? committees.find((c) => c.id === id)?.name ?? "Unknown committee" : null)

  const handleClose = () => {
    setEditing(false)
    setCancelOpen(false)
    setReleaseOpen(false)
    onClose()
  }

  const d = delegate
  const meta = d ? stageOf(d) : null
  const seat = d?.allotment ? `${committeeName(d.allotment.committeeId)} · ${d.allotment.portfolio.name}` : null
  const mail = emailLogs ? emailSummary(emailLogs) : null
  const blocked = d && emailLogs ? addressBlockedIn(emailLogs, d.email) : null
  // What can be sent now, from the delegate's current state. Each builds the
  // current version, so none is called "send again".
  const lastRegistration = emailLogs?.find((l) => l.template === "registration-received")
  const receipt = paymentProof?.proof
  const receiptUrl = delegateId && receipt
    ? `/api/admin/payment-proof/${delegateId}?preview=1&revision=${encodeURIComponent(receipt.submittedAt)}`
    : null
  const notices = d
    ? ([
        lastRegistration && EMAIL_STATUS[lastRegistration.status]?.tone === "bad" && lastRegistration.status === "FAILED"
          ? { key: "registration", label: "Retry registration notice", about: "That their registration was received." }
          : null,
        d.allotment?.emailSentAt ? { key: "allotment", label: "Send current seat details", about: `Their seat now: ${seat ?? ""}.` } : null,
        d.payment && paymentProof && !receipt && ["PENDING", "SENT"].includes(d.payment.status) && d.payment.paymentLink
          ? { key: "payment", label: "Send current payment link", about: `The link to pay ₹${d.payment.amountInr.toLocaleString("en-IN")}.` }
          : null,
      ].filter(Boolean) as { key: "registration" | "allotment" | "payment"; label: string; about: string }[])
    : []
  const followUpDue = !!d?.nextFollowUpAt && new Date(d.nextFollowUpAt) <= new Date()
  const unpaid = d?.payment && ["PENDING", "SENT", "FAILED"].includes(d.payment.status)
  const choices = d
    ? [
        { rank: "1st", committee: committeeName(d.pref1CommitteeId), seat: d.pref1Portfolio },
        ...(d.coDelegate ? [] : [{ rank: "2nd", committee: committeeName(d.pref2CommitteeId), seat: d.pref2Portfolio }]),
      ].filter((c) => c.committee)
    : []

  return (
    <>
      <Drawer open={!!d} onOpenChange={(open) => { if (!open) handleClose() }} direction="right">
        <DrawerContent className="flex flex-col overflow-hidden sm:max-w-xl data-[vaul-drawer-direction=right]:sm:max-w-xl">
          <DrawerHeader className="flex flex-row items-start gap-3 border-b border-border/60 px-6 py-5">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="truncate font-heading text-2xl font-medium">{d?.fullName ?? "Delegate"}</DrawerTitle>
              {d && meta && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", meta.pill)}>
                    <span className={cn("size-1.5 rounded-full", meta.dot)} />
                    {meta.label}
                  </span>
                  <span className="truncate">{intra ? d.rollNumber ?? "No roll number" : d.institution}</span>
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!editing && d && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="Write them an email"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const r = await draftMailForDelegates({ ids: [d.id] })
                        if (!r.success) {
                          toast.error(r.error)
                          return
                        }
                        router.push(`/admin/mailer/${r.id}`)
                      })
                    }
                  >
                    <Mail className="size-4" />
                  </Button>
                  <Button variant="ghost" size="icon" title="Edit details" onClick={() => setEditing(true)}>
                    <Edit2 className="size-4" />
                  </Button>
                </>
              )}
              <DrawerClose asChild>
                <Button variant="ghost" size="icon" title="Close">
                  <X className="size-4" />
                </Button>
              </DrawerClose>
            </div>
          </DrawerHeader>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            {d &&
              (editing ? (
                <DelegateEditForm
                  delegate={d}
                  intra={intra}
                  onSuccess={(updated) => {
                    setEditing(false)
                    onUpdated(updated)
                  }}
                  onCancel={() => setEditing(false)}
                />
              ) : (
                <div className="space-y-6">
                  {/* The one thing to do next for this delegate. */}
                  <div className="rounded-xl border border-border/70 bg-muted/30 p-5">
                    {(d.status === "REGISTERED" || d.status === "WAITLISTED") && (
                      <>
                        <p className="font-medium">{d.status === "WAITLISTED" ? "On the waitlist" : "Waiting for a seat"}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {choices[0] ? `Wants ${choices[0].committee}${choices[0].seat ? ` · ${choices[0].seat}` : ""}` : "Has not chosen a committee."}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Link href={`/admin/allotment?delegate=${d.id}`} className={buttonVariants({ size: "sm" })}>
                            <Armchair className="size-4" /> Allot seat
                          </Link>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={isPending}
                            onClick={() =>
                              runAction(
                                () => waitlistDelegate(d.id, d.status === "REGISTERED"),
                                d.status === "REGISTERED" ? "Moved to the waitlist." : "Back to waiting for a seat.",
                              )
                            }
                          >
                            <Clock className="size-4" /> {d.status === "REGISTERED" ? "Waitlist" : "Take off waitlist"}
                          </Button>
                        </div>
                      </>
                    )}
                    {(d.status === "ALLOTTED" || d.status === "PAYMENT_SENT") && (
                      <>
                        <p className="font-medium">{seat}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {d.payment ? (receipt ? "Receipt awaiting verification" : `Waiting on ₹${d.payment.amountInr.toLocaleString("en-IN")}`) : "No payment request yet."}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          {unpaid && paymentProof?.canVerify && !receipt && (
                            <Button size="sm" disabled={isPending} onClick={() => runAction(() => markPaidOffline(d.id, null), "Payment confirmed.")}>
                              <CheckCircle className="size-4" /> Mark as paid
                            </Button>
                          )}
                          {d.allotment && paymentProof?.canVerify && !receipt && (
                            <Button variant="outline" size="sm" disabled={isPending} onClick={() => setReleaseOpen(true)}>Unallot seat</Button>
                          )}
                          {paymentProof && !receipt && (
                            <Button variant="outline" size="sm" disabled={isPending} onClick={() => runAction(() => regeneratePaymentLink(d.id), "New payment link sent.")}>
                              <Link2 className="size-4" /> New pay link
                            </Button>
                          )}
                          <Button variant="ghost" size="sm" disabled={isPending} onClick={() => runAction(() => compDelegate(d.id), "Made free. They are confirmed.")}>
                            <Gift className="size-4" /> Waive fee
                          </Button>
                        </div>
                      </>
                    )}
                    {d.status === "CONFIRMED" && !d.allotment && (
                      <>
                        <p className="font-medium">Accepted, needs a seat</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {choices[0] ? `Wants ${choices[0].committee}${choices[0].seat ? ` · ${choices[0].seat}` : ""}` : "Has not chosen a committee."}
                        </p>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Link href={`/admin/allotment?delegate=${d.id}`} className={buttonVariants({ size: "sm" })}>
                            <Armchair className="size-4" /> Allot seat
                          </Link>
                        </div>
                      </>
                    )}
                    {d.status === "CONFIRMED" && d.allotment && (
                      <>
                        <p className="font-medium">{seat}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {d.payment && d.payment.amountInr > 0 ? `Paid ₹${d.payment.amountInr.toLocaleString("en-IN")}` : "Confirmed, nothing to pay."}
                        </p>
                      </>
                    )}
                    {d.status === "CANCELLED" && (
                      <>
                        <p className="font-medium">Removed from the event</p>
                        <p className="mt-1 text-sm text-muted-foreground">Their seat, if they had one, went back on the board.</p>
                      </>
                    )}
                    {/* Email them now: the current version, to the current address. A
                        bounced or spam-flagged address is fixed first, not retried. */}
                    {blocked ? (
                      <div className="mt-4 space-y-2 border-t border-border/60 pt-4 text-sm">
                        <p className="flex items-center gap-2 font-medium text-destructive">
                          <AlertCircle className="size-4" />
                          {blocked === "BOUNCED" ? `${d.email} bounced.` : `${d.email} marked our email as spam.`}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Fix the address</Button>
                          <a
                            href={`https://wa.me/${d.whatsapp.replace(/\D/g, "")}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={buttonVariants({ size: "sm", variant: "ghost" })}
                          >
                            Message on WhatsApp
                          </a>
                        </div>
                      </div>
                    ) : notices.length > 0 && (
                      <div className="mt-4 space-y-2 border-t border-border/60 pt-4 text-sm">
                        {noticeTarget ? (
                          <>
                            <p>
                              <span className="font-medium">{`To ${d.email}: `}</span>
                              {notices.find((n) => n.key === noticeTarget)?.about}
                            </p>
                            <div className="flex gap-2">
                              <Button size="sm" disabled={sendingNotice} onClick={confirmNotice}>
                                <Send className="size-3.5" /> {sendingNotice ? "Sending…" : "Send it"}
                              </Button>
                              <Button size="sm" variant="ghost" disabled={sendingNotice} onClick={() => setNoticeTarget(null)}>
                                Cancel
                              </Button>
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {notices.map((n) => (
                              <Button key={n.key} size="sm" variant="ghost" onClick={() => setNoticeTarget(n.key)}>
                                <Mail className="size-3.5" /> {n.label}
                              </Button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {followUpDue && (
                      <p className="mt-4 flex items-center gap-2 text-sm font-medium text-amber-700 dark:text-amber-300">
                        <AlertCircle className="size-4" /> {`Follow-up due since ${formatDate(d.nextFollowUpAt!)}`}
                      </p>
                    )}
                    {d.query && (
                      <p className="mt-4 flex items-start gap-2 text-sm">
                        <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600" />
                        <span>
                          <span className="font-medium">They asked: </span>
                          {d.query}
                        </span>
                      </p>
                    )}
                  </div>

                  {d.payment && (receipt || proofError) && (
                    <section aria-label="Payment receipt" className="space-y-3 rounded-xl border border-border p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h3 className="font-semibold">Payment receipt</h3>
                          {receipt && <p className="text-xs text-muted-foreground">{formatDateTime(receipt.submittedAt)}</p>}
                          {receipt?.reference && <p className="mt-1 break-all text-xs">Reference {receipt.reference}</p>}
                        </div>
                        {receiptUrl && <a className={buttonVariants({ size: "sm", variant: "outline" })} href={receiptUrl} target="_blank" rel="noopener noreferrer">Open receipt ↗</a>}
                      </div>
                      {receipt?.isImage && receiptUrl && (
                        <a href={receiptUrl} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-border bg-muted/30 p-2">
                          {/* The protected route issues a fresh, short-lived receipt URL. */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={receiptUrl} className="mx-auto max-h-72 max-w-full object-contain" alt="Delegate’s uploaded payment screenshot" />
                        </a>
                      )}
                      {proofError && <p role="status" className="text-sm text-muted-foreground">Could not refresh the receipt. Retrying shortly.</p>}
                      {receipt && unpaid && paymentProof?.canVerify && (
                        <div className="flex flex-wrap items-center gap-3">
                          <p className="basis-full text-xs text-muted-foreground">Match the receipt to ₹{d.payment.amountInr.toLocaleString("en-IN")} in the bank statement.</p>
                          <Button size="sm" disabled={isPending} onClick={() => runAction(() => markPaidOffline(d.id, receipt.submittedAt), "Payment confirmed.")}>
                            <CheckCircle className="size-4" /> Confirm payment
                          </Button>
                        </div>
                      )}
                    </section>
                  )}

                  <div className="text-sm">
                    <Section title="Contact" defaultOpen>
                      <div className="divide-y divide-border/40">
                        <Row label="Email">
                          <a href={`mailto:${d.email}`} className="hover:underline">{d.email}</a>
                        </Row>
                        <Row label="WhatsApp">
                          <a href={`https://wa.me/${d.whatsapp.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{d.whatsapp}</a>
                        </Row>
                        {d.altPhone && <Row label="Other phone">{d.altPhone}</Row>}
                      </div>
                    </Section>

                    <Section title="Application" defaultOpen={intra} hint={`registered ${formatDate(d.createdAt)}`}>
                      <div className="divide-y divide-border/40">
                        {choices.length === 0 ? (
                          <Row label="Choices">None given</Row>
                        ) : (
                          choices.map((c) => (
                            <Row key={c.rank} label={`${c.rank} choice`}>
                              {`${c.committee}${c.seat ? ` · ${c.seat}` : ""}`}
                            </Row>
                          ))
                        )}
                        {!intra && <Row label="College">{d.isDtu ? "DTU" : d.institution}</Row>}
                        {intra && d.rollNumber && <Row label="Roll number">{d.rollNumber}</Row>}
                        {!intra && d.needsAccommodation && <Row label="Accommodation">{d.outsideNcr ? "Needed, from outside NCR" : "Needed"}</Row>}
                        {d.reference && <Row label="Heard about us">{d.reference}</Row>}
                        {!intra && <Row label="Came from">{d.source === "SELF" ? "Website form" : d.source === "MANUAL" ? "Added by staff" : d.source === "CROSS_DEL" ? "Cross delegation" : d.source.toLowerCase()}</Row>}
                      </div>
                      {d.munExperience && (
                        <div className="mt-3 rounded-lg bg-muted/40 p-3">
                          <p className="text-xs text-muted-foreground">MUN experience</p>
                          <p className="mt-1 whitespace-pre-wrap">{d.munExperience}</p>
                        </div>
                      )}
                    </Section>

                    {d.coDelegate && (
                      <Section title="Co-delegate" hint={d.coDelegate.fullName}>
                        <div className="divide-y divide-border/40">
                          <Row label="Email">{d.coDelegate.email}</Row>
                          <Row label="Phone">{d.coDelegate.phone}</Row>
                          {d.coDelegate.institution && <Row label="College">{d.coDelegate.institution}</Row>}
                        </div>
                      </Section>
                    )}

                    {d.payment && (
                      <Section title="Payment" hint={`₹${d.payment.amountInr.toLocaleString("en-IN")} · ${d.payment.status.toLowerCase()}`}>
                        <div className="divide-y divide-border/40">
                          <Row label="Through">{d.payment.provider.replace(/_/g, " ")}</Row>
                          {d.payment.confirmedAt && <Row label="Confirmed">{formatDate(d.payment.confirmedAt)}</Row>}
                          {d.payment.paymentLink && (
                            <Row label="Pay link">
                              <button
                                type="button"
                                className="text-primary hover:underline"
                                onClick={() => {
                                  void navigator.clipboard.writeText(d.payment!.paymentLink!)
                                  toast.success("Link copied.")
                                }}
                              >
                                Copy link
                              </button>
                            </Row>
                          )}
                        </div>
                      </Section>
                    )}

                    <Section
                      title="Calls and notes"
                      hint={contacts === null ? undefined : contacts.length === 0 ? "none yet" : `${contacts.length}`}
                      defaultOpen={followUpDue}
                    >
                      <div className="space-y-3">
                        <div className="flex flex-wrap gap-1.5">
                          {CONTACT_OPTIONS.map((o) => (
                            <button
                              key={o.value}
                              type="button"
                              onClick={() => setOutcome(o.value)}
                              className={cn(
                                "rounded-full border px-3 py-1 text-xs transition-colors",
                                outcome === o.value ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-muted",
                              )}
                            >
                              {o.label}
                            </button>
                          ))}
                        </div>
                        <textarea
                          value={contactNote}
                          onChange={(e) => setContactNote(e.target.value)}
                          rows={2}
                          maxLength={1000}
                          placeholder={outcome === "NOTE" ? "What should the team know?" : "What was said (optional)"}
                          className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
                        />
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="flex items-center gap-2 text-xs text-muted-foreground">
                            Follow up by (optional)
                            <input
                              type="datetime-local"
                              value={followUpLocal}
                              onChange={(e) => setFollowUpLocal(e.target.value)}
                              className="h-9 rounded-lg border border-input bg-background px-2 text-xs"
                            />
                          </label>
                          <Button size="sm" className="ml-auto" disabled={savingContact} onClick={saveContact}>
                            {savingContact ? "Saving…" : "Log it"}
                          </Button>
                        </div>
                        {contacts && contacts.length > 0 && (
                          <ul className="space-y-2 pt-2">
                            {contacts.map((c) => (
                              <li key={c.id} className="rounded-lg bg-muted/40 px-3 py-2.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-medium">{outcomeLabel(c.outcome)}</span>
                                  <span className="text-xs text-muted-foreground">{formatDate(c.createdAt)}</span>
                                </div>
                                {c.note && <p className="mt-1 whitespace-pre-wrap text-sm">{c.note}</p>}
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {c.createdBy}
                                  {c.followUpAt && ` · follow up by ${formatDate(c.followUpAt)}`}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </Section>

                    <Section title="Emails" hint={mail?.hint} alert={mail?.alert} defaultOpen={mail?.alert}>
                      {emailLogs && emailLogs.length > 0 ? (
                        <ul className="space-y-1">
                          {emailLogs.map((log) => {
                            const st = EMAIL_STATUS[log.status] ?? { label: log.status.toLowerCase(), tone: "bad" as const }
                            return (
                              <li key={log.id} className="flex items-start gap-3 rounded-lg px-2 py-2">
                                <span
                                  className={cn(
                                    "mt-1.5 size-2 shrink-0 rounded-full",
                                    st.tone === "ok" ? "bg-emerald-500" : st.tone === "wait" ? "bg-amber-500" : "bg-red-500",
                                  )}
                                />
                                <div className="min-w-0 flex-1">
                                  <p className="truncate">{emailLabel(log.template)}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {`${formatDate(log.sentAt)} · ${log.toEmail} · `}
                                    <span className={st.tone === "bad" ? "text-destructive" : ""}>{st.label}</span>
                                  </p>
                                  {st.tone === "bad" && log.error && <p className="truncate text-xs text-muted-foreground">{log.error.replace(/\s*\[ses:[^\]]+\]$/, "")}</p>}
                                </div>
                              </li>
                            )
                          })}
                        </ul>
                      ) : (
                        <p className="text-muted-foreground">{emailLogs === null ? "Loading…" : "Nothing sent yet."}</p>
                      )}
                    </Section>
                  </div>

                  {d.status !== "CANCELLED" &&
                    (cancelOpen ? (
                      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
                        <p className="font-medium">{`Remove ${d.fullName} from this event?`}</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          Any seat they hold goes back on the board and unpaid payment links are dropped. A settled payment has to be refunded first.
                        </p>
                        <div className="mt-4 flex justify-end gap-2">
                          <Button variant="outline" size="sm" disabled={isPending} onClick={() => setCancelOpen(false)}>
                            Keep them
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={isPending}
                            onClick={() => runAction(() => cancelDelegate(d.id), "Removed from the event. Their seat is free again.", () => setCancelOpen(false))}
                          >
                            Remove from event
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex justify-end pt-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-muted-foreground hover:text-destructive"
                          disabled={isPending}
                          onClick={() => setCancelOpen(true)}
                        >
                          Remove from event
                        </Button>
                      </div>
                    ))}
                </div>
              ))}
          </div>
        </DrawerContent>
      </Drawer>

      <ConfirmDialog
        open={releaseOpen && !!d?.allotment}
        onOpenChange={setReleaseOpen}
        title="Unallot this seat?"
        description={`${seat ?? "The portfolio"} will open again. The delegate returns to waiting, and the current payment request closes. Check for an offline payment before confirming.`}
        confirmLabel="Unallot seat"
        pending={isPending}
        destructive
        onConfirm={() => {
          if (!d?.allotment) return
          const allotment = d.allotment
          startTransition(async () => {
            const result = await revokeAllotment({ allotmentId: allotment.id, portfolioId: allotment.portfolioId, delegateId: d.id })
            if (!result.success) {
              toast.error(result.error ?? "Could not release the seat.")
              return
            }
            toast.success("Seat released and available to allot.")
            handleClose()
            router.refresh()
          })
        }}
      />
    </>
  )
}
