import { NextResponse } from "next/server"
import { requireStaff } from "@/lib/authz"
import { presignDownload } from "@/lib/media/s3"
import { prisma } from "@/lib/prisma"

export async function GET(request: Request, { params }: { params: Promise<{ delegateId: string }> }) {
  await requireStaff()
  const { delegateId } = await params
  const payment = await prisma.payment.findUnique({ where: { delegateId }, select: { id: true, proofKey: true } })
  if (!payment?.proofKey?.startsWith(`payment-proofs/${payment.id}/`)) return new NextResponse(null, { status: 404 })
  const preview = new URL(request.url).searchParams.get("preview") === "1"
  const response = NextResponse.redirect(await presignDownload(payment.proofKey, 60, !preview))
  response.headers.set("Cache-Control", "private, no-store")
  response.headers.set("Referrer-Policy", "no-referrer")
  return response
}
