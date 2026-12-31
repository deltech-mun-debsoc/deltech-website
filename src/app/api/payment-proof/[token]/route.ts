import { randomUUID } from "node:crypto"
import { NextResponse } from "next/server"
import { deleteObject, putObject, s3Config } from "@/lib/media/s3"
import { prisma } from "@/lib/prisma"
import { rateLimit } from "@/lib/rate-limit"
import { MANUAL_PAYMENT_PROVIDERS, MAX_PAYMENT_PROOF_BYTES, PAYMENT_PROOF_STATUSES, proofFileType } from "@/lib/payments/proof"

const eligible = {
  provider: { in: MANUAL_PAYMENT_PROVIDERS },
  status: { in: [...PAYMENT_PROOF_STATUSES] },
  delegate: { status: { in: ["ALLOTTED", "PAYMENT_SENT"] as ("ALLOTTED" | "PAYMENT_SENT")[] }, allotment: { emailSentAt: { not: null } } },
}
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!/^[a-z0-9_-]{16,128}$/i.test(token)) return refuse("Payment link not found.", 404)
  const payment = await prisma.payment.findFirst({
    where: { ...eligible, delegate: { ...eligible.delegate, publicToken: token } },
    select: { id: true, proofKey: true },
  })
  if (!payment) return refuse("This payment is no longer accepting proof.", 404)
  if (!s3Config()) return refuse("Uploads are temporarily unavailable. Contact the secretariat.", 503)
  const reference = (request.headers.get("X-Payment-Reference") ?? "").trim()
  if (reference && !/^[A-Za-z0-9 /_-]{3,80}$/.test(reference)) return refuse("Enter a valid bank transaction reference.", 400)
  if (!request.body || Number(request.headers.get("Content-Length")) > MAX_PAYMENT_PROOF_BYTES) {
    return refuse("Choose a file up to 5 MB.", 413)
  }

  const limit = await rateLimit({ name: "payment-proof", limit: 10, windowMs: 60 * 60_000 }, payment.id)
  if (!limit.ok) return refuse("Too many upload attempts. Try again in an hour.", 429)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_PAYMENT_PROOF_BYTES) {
        await reader.cancel().catch(() => {})
        return refuse("Choose a file up to 5 MB.", 413)
      }
      chunks.push(value)
    }
  } catch {
    return refuse("The upload was interrupted. Try again.", 400)
  } finally {
    reader.releaseLock()
  }

  const bytes = Buffer.concat(chunks, size)
  const type = proofFileType(bytes)
  if (!type) return refuse("Upload a PNG, JPG or PDF receipt.", 400)
  const key = `payment-proofs/${payment.id}/${randomUUID()}.${type.extension}`
  try {
    await putObject(key, bytes, type.mime, true)
    const result = await prisma.payment.updateMany({
      where: { ...eligible, id: payment.id, proofKey: payment.proofKey },
      data: { proofKey: key, proofReference: reference || null, proofSubmittedAt: new Date() },
    })
    if (!result.count) {
      await deleteObject(key).catch(console.error)
      return refuse("The payment changed. Refresh the page before uploading again.", 409)
    }
  } catch (error) {
    console.error("[payment-proof] Upload failed", error)
    // Leave an object in place if the database result is ambiguous. A committed receipt
    // must remain readable even if the request disconnected before receiving the result.
    const saved = await prisma.payment.findUnique({ where: { id: payment.id }, select: { proofKey: true } }).catch(() => undefined)
    if (saved?.proofKey !== key) {
      if (saved !== undefined) await deleteObject(key).catch(console.error)
      return refuse("Could not save the receipt. Try again.", 503)
    }
  }
  if (payment.proofKey) await deleteObject(payment.proofKey).catch(console.error)
  return NextResponse.json({ success: true })
}
