"use client"

import { QRCodeSVG } from "qrcode.react"

export function QRBlock({ checkoutUrl, amountInr }: { checkoutUrl: string; amountInr: number }) {
  return (
    <figure className="space-y-3 rounded-xl border border-border bg-card p-5 text-center">
      <div className="mx-auto w-fit max-w-full rounded-lg bg-white p-4">
        <QRCodeSVG value={checkoutUrl} size={192} level="M" title="Scan to open fixed-amount checkout" className="h-auto max-w-full" />
      </div>
      <figcaption className="text-sm text-muted-foreground">
        Scan with your camera to open checkout for <strong className="text-foreground">₹{amountInr.toLocaleString("en-IN")}</strong>.
      </figcaption>
    </figure>
  )
}
