import type { PaymentProvider } from "./index"
import { absoluteAppUrl } from "@/lib/app-url"

interface RazorpayPaymentLinkResponse {
  id: string
  short_url: string
  status: string
  amount_paid: number
}

export class RazorpayProvider implements PaymentProvider {
  private auth(): string {
    const keyId = process.env.RAZORPAY_KEY_ID ?? ""
    const keySecret = process.env.RAZORPAY_KEY_SECRET ?? ""
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`
  }

  async cancelUnpaidLink(linkId: string): Promise<boolean> {
    if (!/^plink_[A-Za-z0-9]+$/.test(linkId)) return false
    const url = `https://api.razorpay.com/v1/payment_links/${linkId}`
    const request = (suffix = "", method = "GET") => fetch(url + suffix, {
      method,
      headers: { "Content-Type": "application/json", Authorization: this.auth() },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    })
    const read = await request()
    if (!read.ok) return false
    const existing = (await read.json()) as RazorpayPaymentLinkResponse
    if (existing.amount_paid !== 0) return false
    if (["cancelled", "expired"].includes(existing.status)) return true
    if (existing.status !== "created") return false
    const cancelled = await request("/cancel", "POST")
    if (!cancelled.ok) return false
    const result = (await cancelled.json()) as RazorpayPaymentLinkResponse
    return result.status === "cancelled" && result.amount_paid === 0
  }

  async createPaymentLink({
    delegateId,
    publicToken,
    amountInr,
    email,
  }: {
    delegateId: string
    publicToken: string
    amountInr: number
    email: string
  }): Promise<{ link: string; orderId?: string }> {

    const res = await fetch("https://api.razorpay.com/v1/payment_links", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: this.auth(),
      },
      body: JSON.stringify({
        amount: amountInr * 100, // paise
        currency: "INR",
        accept_partial: false,
        description: "DelTech MUN Registration Fee",
        customer: { email },
        notify: { email: process.env.APP_ENV !== "staging" },
        reminder_enable: false,
        notes: { delegateId },
        // After payment, Razorpay redirects back to our pay page
        callback_url: absoluteAppUrl(`/pay/${publicToken}`),
        callback_method: "get",
      }),
    })

    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Razorpay API error ${res.status}: ${err}`)
    }

    const data = (await res.json()) as RazorpayPaymentLinkResponse
    return { link: data.short_url, orderId: data.id }
  }
}
