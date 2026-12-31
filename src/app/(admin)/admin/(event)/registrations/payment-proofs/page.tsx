import Link from "next/link"
import { PageHeader } from "@/app/(admin)/_components/page-header"
import { buttonVariants } from "@/components/ui/button"
import { requireStaff } from "@/lib/authz"
import { formatDateTime } from "@/lib/datetime"
import { currentEventScope } from "@/lib/event"
import { PAYMENT_PROOF_STATUSES } from "@/lib/payments/proof"
import { prisma } from "@/lib/prisma"
import { DelegateTabs } from "../_components/delegate-tabs"
import { ConfirmProof } from "./confirm-proof"

const PAGE_SIZE = 50
const href = "/admin/registrations/payment-proofs"

export default async function PaymentProofsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const session = await requireStaff()
  const scope = await currentEventScope()
  const page = Math.max(1, Math.min(10_000, Number.parseInt((await searchParams).page ?? "", 10) || 1))
  const proofs = await prisma.payment.findMany({
    where: { proofSubmittedAt: { not: null }, status: { in: [...PAYMENT_PROOF_STATUSES] }, delegate: scope },
    orderBy: [{ proofSubmittedAt: "asc" }, { id: "asc" }],
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE + 1,
    select: {
      amountInr: true,
      proofReference: true,
      proofSubmittedAt: true,
      delegate: { select: { id: true, fullName: true, email: true, allotment: { select: { portfolio: { select: { name: true, committee: { select: { name: true } } } } } } } },
    },
  })
  const canConfirm = (session.user as { role?: string } | undefined)?.role === "ADMIN"

  return (
    <div className="space-y-6">
      <DelegateTabs />
      <PageHeader title="Payment proofs" description="Match each receipt against the bank statement before confirming the delegate’s seat." />
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr><th className="p-3">Delegate</th><th className="p-3">Allotment</th><th className="p-3">Fee</th><th className="p-3">Reference</th><th className="p-3">Received</th><th className="p-3">Review</th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {proofs.slice(0, PAGE_SIZE).map(({ delegate, amountInr, proofReference, proofSubmittedAt }) => (
              <tr key={delegate.id}>
                <td className="p-3"><p className="font-medium">{delegate.fullName}</p><p className="text-xs text-muted-foreground">{delegate.email}</p></td>
                <td className="p-3">{delegate.allotment?.portfolio.committee.name} · {delegate.allotment?.portfolio.name}</td>
                <td className="p-3 tabular-nums">₹{amountInr.toLocaleString("en-IN")}</td>
                <td className="p-3">{proofReference || "None provided"}</td>
                <td className="p-3">{proofSubmittedAt ? formatDateTime(proofSubmittedAt) : ""}</td>
                <td className="p-3">
                  <div className="flex gap-2">
                    <a className={buttonVariants({ size: "sm", variant: "outline" })} href={`/api/admin/payment-proof/${delegate.id}`}>Download receipt</a>
                    {canConfirm && proofSubmittedAt && <ConfirmProof id={delegate.id} name={delegate.fullName} amount={amountInr} submittedAt={proofSubmittedAt.toISOString()} />}
                  </div>
                </td>
              </tr>
            ))}
            {!proofs.length && <tr><td className="p-5 text-muted-foreground" colSpan={6}>No receipts waiting on this page.</td></tr>}
          </tbody>
        </table>
      </div>
      <nav className="flex gap-2" aria-label="Payment proof pages">
        {page > 1 && <Link href={`${href}?page=${page - 1}`} className={buttonVariants({ variant: "outline" })}>Previous</Link>}
        {proofs.length > PAGE_SIZE && <Link href={`${href}?page=${page + 1}`} className={buttonVariants({ variant: "outline" })}>Next</Link>}
      </nav>
    </div>
  )
}
