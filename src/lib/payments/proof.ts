export const MAX_PAYMENT_PROOF_BYTES = 5 * 1024 * 1024

export const MANUAL_PAYMENT_PROVIDERS = ["upi_qr", "static_link"]
export const PAYMENT_PROOF_STATUSES = ["PENDING", "SENT", "FAILED"] as const

export function proofFileType(bytes: Uint8Array) {
  const startsWith = (signature: number[]) => signature.every((value, index) => bytes[index] === value)
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", extension: "png" }
  if (startsWith([0xff, 0xd8, 0xff])) return { mime: "image/jpeg", extension: "jpg" }
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: "application/pdf", extension: "pdf" }
  return null
}
