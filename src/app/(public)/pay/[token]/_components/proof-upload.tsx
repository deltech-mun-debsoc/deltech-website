"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { MAX_PAYMENT_PROOF_BYTES } from "@/lib/payments/proof"

export function ProofUpload({ token, submitted }: { token: string; submitted: boolean }) {
  const router = useRouter()
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)
  const [pending, startTransition] = useTransition()

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault()
      setError("")
      const data = new FormData(event.currentTarget)
      const file = data.get("proof")
      if (!(file instanceof File) || !file.size || file.size > MAX_PAYMENT_PROOF_BYTES) {
        setError("Choose a receipt up to 5 MB.")
        return
      }
      startTransition(async () => {
        try {
          const res = await fetch(`/api/payment-proof/${encodeURIComponent(token)}`, {
            method: "POST",
            body: file,
            headers: { "X-Payment-Reference": String(data.get("reference") ?? "").trim() },
          })
          const result = await res.json()
          if (!res.ok) {
            setError(result.error ?? "The receipt could not be uploaded.")
            return
          }
          setSaved(true)
          router.refresh()
        } catch {
          setError("The upload was interrupted. Try again.")
        }
      })
    }}>
      {(submitted || saved) && <p role="status" className="rounded-lg bg-muted px-4 py-3 text-sm">Receipt received. The secretariat will verify your payment.</p>}
      <div className="space-y-2">
        <Label htmlFor="payment-proof">Payment receipt</Label>
        <Input id="payment-proof" name="proof" type="file" accept=".jpg,.jpeg,.png,.pdf" required disabled={pending} />
        <p className="text-xs text-muted-foreground">JPG, PNG or PDF up to 5 MB.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="payment-reference">Transaction reference (optional)</Label>
        <Input id="payment-reference" name="reference" maxLength={80} pattern="[A-Za-z0-9 /_\-]{3,80}" placeholder="UPI reference or bank transaction ID" disabled={pending} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Uploading…" : submitted || saved ? "Replace receipt" : "Submit receipt"}</Button>
    </form>
  )
}
