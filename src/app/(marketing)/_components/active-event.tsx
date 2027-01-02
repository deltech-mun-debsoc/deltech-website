import Link from "next/link"
import { ArrowUpRight, CalendarDays, MapPin } from "lucide-react"
import { t } from "@/content/strings"
import type { Content } from "@/content/contentSchema"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import photo from "@/photos/address.webp"
import { ConferenceHero } from "./conference-hero"

export function ActiveEvent({ content, acceptsRegistrations }: { content: Content; acceptsRegistrations: boolean }) {
  const sections = content.publicSections
  const kind = content.activeEventLabel || (content.eventMode === "INTRA_MUN" ? t("marketing.eventKindIntra") : t("marketing.eventKindFlagship"))
  const next = acceptsRegistrations
    ? { href: "/register", label: content.landingHero.ctaLabel || t("nav.register") }
    : sections.matrix
      ? { href: "/availability", label: t("marketing.seeCommittees") }
      : sections.dispatch
        ? { href: "/blog", label: t("marketing.readDispatch") }
        : null

  return (
    <ConferenceHero
      title={content.activeEventName || t("brand.name")}
      eyebrow={kind}
      description={content.landingHero.subtitle}
      photo={photo}
      photoAlt={t("marketing.gallery.altAddress")}
      actions={next && <Link href={next.href} className={cn(buttonVariants({ size: "lg" }), "rounded-full bg-[#f5cc5d] px-5 font-semibold text-[#12392d] hover:bg-[#ffe088]")}>
        {next.label}<ArrowUpRight />
      </Link>}
      details={
        <dl className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm font-medium">
          <div className="flex items-center gap-2"><CalendarDays className="size-4" aria-hidden /><dt className="sr-only">{t("marketing.eventDateLabel")}</dt><dd>{content.conferenceDates || t("marketing.datesPending")}</dd></div>
          <div className="flex items-center gap-2"><MapPin className="size-4" aria-hidden /><dt className="sr-only">{t("marketing.eventVenueLabel")}</dt><dd>{content.venue || t("marketing.venuePending")}</dd></div>
          {sections.registration && <div className="flex items-center gap-2 lg:ml-auto">
            <dt className="sr-only">Registration</dt><dd className="flex items-center gap-2">
              <span className={cn("size-2 rounded-full", acceptsRegistrations ? "bg-emerald-700" : "bg-stone-600")} aria-hidden />
              {acceptsRegistrations ? t("marketing.registrationOpenStatus") : t("marketing.registrationClosedStatus")}
            </dd>
          </div>}
        </dl>
      }
    />
  )
}
