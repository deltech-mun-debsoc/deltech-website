import Link from "next/link"
import { BrandBar } from "@/components/auth-stage"
import { notFound } from "next/navigation"
import { prisma } from "@/lib/prisma"
import { cn } from "@/lib/utils"
import { buttonVariants } from "@/components/ui/button"
import { QRBlock } from "./_components/qr-block"
import { getContent } from "@/lib/settings"
import { s3Config } from "@/lib/media/s3"
import { externalPaymentUrl } from "@/lib/payments/public-link"
import { MANUAL_PAYMENT_PROVIDERS } from "@/lib/payments/proof"
import { ProofUpload } from "./_components/proof-upload"

export const metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" }

export default async function PayPage(props: {
  params: Promise<{ token: string }>
}) {
  const { token } = await props.params

  // token = Delegate.publicToken (random, unguessable, never the row id)
  const delegate = await prisma.delegate.findUnique({
    where: { publicToken: token },
    include: {
      payment: true,
      allotment: {
        include: {
          portfolio: {
            include: {
              committee: { select: { name: true } },
            },
          },
        },
      },
    },
  })

  // An unknown token really is a 404. But a *valid* token whose payment row is
  // missing is a different situation: the delegate is registered and simply has
  // nothing to pay yet, or an allotment half-completed. Showing them the
  // marketing "Page not found" card left them unable to tell whether their
  // money had gone somewhere or whether they were registered at all.
  if (!delegate) notFound()

  if (!delegate.payment || !delegate.allotment?.emailSentAt) {
    return (
      <>
        <BrandBar />
        <div className="mx-auto w-full max-w-lg px-4 py-16">
          <h1 className="text-3xl font-semibold">Nothing to pay yet</h1>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">
            {delegate.fullName}, your registration is on file. The payment link comes with your allotment email.
          </p>
          <Link href={`/status/${delegate.publicToken}`} className={cn(buttonVariants({ variant: "outline" }), "mt-6")}>
            Check your application status
          </Link>
        </div>
      </>
    )
  }

  const content = await getContent()
  const { payment, allotment } = delegate
  const isPaid =
    ["PAID", "OFFLINE", "COMPED"].includes(payment.status) ||
    delegate.status === "CONFIRMED"

  const externalLink = externalPaymentUrl(payment.paymentLink)
  const proofForm = externalPaymentUrl(content.paymentProofUrl)
  const maySubmitProof = !isPaid && MANUAL_PAYMENT_PROVIDERS.includes(payment.provider) &&
    ["ALLOTTED", "PAYMENT_SENT"].includes(delegate.status)
  const uploadEnabled = maySubmitProof && !!s3Config()

  // UPI intent string, only built when provider is upi_qr
  const upiString =
    payment.provider === "upi_qr"
      ? (() => {
          const vpa = content.upiVpa.trim()
          const payeeName = content.upiPayeeName.trim()
          if (!vpa || !payeeName) return null
          return (
            `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(payeeName)}` +
            `&am=${payment.amountInr.toFixed(2)}&tn=${encodeURIComponent("DelTech MUN fee")}&cu=INR`
          )
        })()
      : null

  return (
    <>
      <BrandBar />
      <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-12 sm:py-16">
          <div>
            <p className="text-sm text-muted-foreground">{delegate.fullName} · {delegate.email}</p>
            <h1 className="mt-1 text-3xl font-semibold">
              {isPaid ? "Payment received" : <>Pay ₹{payment.amountInr.toLocaleString("en-IN")}</>}
            </h1>
          </div>

          {allotment && (
            <dl className="grid grid-cols-2 gap-4 rounded-lg border border-border p-4 text-base">
              <div><dt className="text-sm text-muted-foreground">Committee</dt><dd className="font-medium">{allotment.portfolio.committee.name}</dd></div>
              <div><dt className="text-sm text-muted-foreground">Portfolio</dt><dd className="font-medium">{allotment.portfolio.name}</dd></div>
            </dl>
          )}

          {!isPaid && content.paymentDeadline && <p className="text-sm text-muted-foreground">Pay by <strong className="text-foreground">{content.paymentDeadline}</strong></p>}

          {isPaid ? (
            <p className="text-base text-muted-foreground">Your seat is confirmed.</p>
          ) : (payment.provider === "razorpay" || payment.provider === "static_link") && externalLink ? (
            <div className="space-y-3">
              <a href={externalLink} className={cn(buttonVariants({ size: "lg" }), "w-full")}>
                {payment.provider === "razorpay" ? `Pay ₹${payment.amountInr.toLocaleString("en-IN")} with Razorpay` : "Open payment link"}
              </a>
            </div>
          ) : upiString ? (
            <QRBlock
              upiString={upiString}
              amountInr={payment.amountInr}
              payeeName={content.upiPayeeName}
              upiVpa={content.upiVpa}
            />
          ) : (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-5">
              <p className="font-semibold">Payment is not configured yet.</p>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                The secretariat has not published a valid payment destination. Do not transfer money to an unverified QR.
                {content.secretariatEmail && <> Contact <a className="font-semibold text-primary underline" href={"mailto:" + content.secretariatEmail}>{content.secretariatEmail}</a>.</>}
              </p>
            </div>
          )}

          {maySubmitProof && (uploadEnabled || proofForm) && (
            <section className="space-y-4 rounded-xl border border-border bg-card p-5 sm:p-6">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">Submit proof after paying</h2>
                <p className="text-sm text-muted-foreground">Send your receipt so the secretariat can reconcile the payment and confirm your seat.</p>
              </div>
              {uploadEnabled && <ProofUpload token={token} submitted={Boolean(payment.proofSubmittedAt)} />}
              {proofForm && (
                <a href={proofForm} className={cn(buttonVariants({ variant: "outline" }), "w-full sm:w-auto")} target="_blank" rel="noopener noreferrer">
                  Open external proof form
                </a>
              )}
            </section>
          )}
      </div>
    </>
  )
}
