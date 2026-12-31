"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { markPaidOffline } from "../actions"

export function ConfirmProof({ id, name, amount, submittedAt }: { id: string; name: string; amount: number; submittedAt: string }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const router = useRouter()

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>Confirm payment</Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Confirm payment?"
        description={`Confirm after matching ₹${amount.toLocaleString("en-IN")} for ${name} in the bank statement. This confirms the delegate’s seat.`}
        confirmLabel="Mark as paid"
        pending={pending}
        onConfirm={() => startTransition(async () => {
          const result = await markPaidOffline(id, submittedAt)
          if (result.success) {
            toast.success("Payment confirmed.")
            setOpen(false)
          } else {
            toast.error(result.error ?? "Could not confirm the payment.")
            setOpen(false)
          }
          router.refresh()
        })}
      />
    </>
  )
}
