"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MAX_PAYMENT_PROOF_BYTES } from "@/lib/payments/proof"

export function ProofUpload({ token, submitted, reference }: { token: string; submitted: boolean; reference: string | null }) {
  const router = useRouter()
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const [editing, setEditing] = useState(false)
  const [pending, startTransition] = useTransition()
  const received = submitted || saved

  if (received && !editing) {
    return (
      <div className="space-y-3">
        <p role="status" className="rounded-lg bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          Receipt received. The secretariat will verify your payment.
        </p>
        <Button type="button" variant="outline" onClick={() => setEditing(true)}>Update receipt</Button>
      </div>
    )
  }

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault()
      setError("")
      const data = new FormData(event.currentTarget)
      const file = data.get("proof")
      if (!(file instanceof File) || !file.size || file.size > MAX_PAYMENT_PROOF_BYTES) {
        setError("Choose a JPG, PNG or PDF up to 5 MB.")
        return
      }
      const nextReference = String(data.get("reference") ?? "").trim()
      if (nextReference && !/^[A-Za-z0-9 /_-]{3,80}$/.test(nextReference)) {
        setError("Enter a valid bank transaction reference.")
        return
      }
      startTransition(async () => {
        try {
          const res = await fetch(`/api/payment-proof/${encodeURIComponent(token)}`, {
            method: "POST",
            body: file,
            headers: { "X-Payment-Reference": nextReference },
          })
          const result = await res.json()
          if (!res.ok) {
            setError(result.error ?? "The receipt could not be uploaded.")
            return
          }
          setSaved(true)
          setEditing(false)
          router.refresh()
        } catch {
          setError("The upload was interrupted. Try again.")
        }
      })
    }}>
      <div className="space-y-2">
        <Label htmlFor="payment-proof">Payment receipt</Label>
        <Input id="payment-proof" name="proof" type="file" accept=".jpg,.jpeg,.png,.pdf" required disabled={pending} />
        <p className="text-xs text-muted-foreground">JPG, PNG or PDF up to 5 MB.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="payment-reference">Transaction reference (optional)</Label>
        <Input id="payment-reference" name="reference" defaultValue={reference ?? ""} maxLength={80} placeholder="UPI reference or bank transaction ID" disabled={pending} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>{pending ? "Uploading…" : received ? "Save updated receipt" : "Submit receipt"}</Button>
        {editing && <Button type="button" variant="ghost" disabled={pending} onClick={() => { setEditing(false); setError("") }}>Cancel</Button>}
      </div>
    </form>
  )
}
