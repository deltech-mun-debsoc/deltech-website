import { absoluteAppUrl } from "@/lib/app-url"

// Every provider starts at the delegate's allotment and payment page. The provider's
// stored destination is used for the next step when a payment is still outstanding.
export function publicPaymentLink(publicToken: string): string {
  return absoluteAppUrl(`/pay/${publicToken}`)
}

export function externalPaymentUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.username && !url.password && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ? url.href
      : null
  } catch {
    return null
  }
}
