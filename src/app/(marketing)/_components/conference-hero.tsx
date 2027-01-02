import Image, { type StaticImageData } from "next/image"
import type { ReactNode } from "react"

export function ConferenceHero({ title, eyebrow, description, photo, photoAlt, actions, details }: {
  title: ReactNode
  eyebrow: string
  description?: string
  photo: StaticImageData
  photoAlt: string
  actions: ReactNode
  details?: ReactNode
}) {
  return (
    <section className="bg-[#f4eedc] text-[#12392d]">
      <div className="section-shell py-6 sm:py-9">
        <div className="grid overflow-hidden bg-[#12392d] text-[#f9f3e4] lg:min-h-[34rem] lg:grid-cols-[1.05fr_1fr]">
          <div className="relative z-10 flex flex-col justify-center px-7 py-12 sm:px-12 sm:py-16 xl:px-16">
            <p className="font-mono text-xs font-semibold uppercase tracking-[0.17em] text-[#f5cc5d]">{eyebrow}</p>
            <h1 className="mt-6 max-w-[13ch] text-balance font-heading text-[clamp(3rem,6vw,6.9rem)] font-medium leading-[0.92] tracking-[-0.035em]">{title}</h1>
            {description && <p className="mt-6 max-w-md text-base leading-relaxed text-[#f9f3e4]/85 sm:text-lg">{description}</p>}
            <div className="mt-8 flex flex-wrap items-center gap-4">{actions}</div>
          </div>
          <div className="relative isolate min-h-64 overflow-hidden bg-[#c95f39] sm:min-h-80">
            <Image src={photo} alt={photoAlt} fill priority placeholder="blur" sizes="(min-width: 1024px) 46vw, 100vw" className="object-cover object-center" />
            <div aria-hidden className="pointer-events-none absolute -bottom-36 -right-24 size-72 rounded-full border-[3rem] border-[#f5cc5d] sm:-bottom-48 sm:size-96" />
            <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 hidden w-5 bg-[#c95f39] lg:block" />
          </div>
        </div>
        {details && <div className="border-b border-[#12392d]/20 px-1 py-5">{details}</div>}
      </div>
    </section>
  )
}
