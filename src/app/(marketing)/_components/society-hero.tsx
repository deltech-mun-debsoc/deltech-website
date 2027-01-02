import Link from "next/link"
import { ArrowDownRight, ArrowUpRight } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { t } from "@/content/strings"
import cohort from "@/photos/cohort.webp"
import { ConferenceHero } from "./conference-hero"

export function SocietyHero({ showTeam }: { showTeam: boolean }) {
  return (
    <ConferenceHero
      eyebrow="Delhi Technological University"
      title={<>{t("marketing.societyHeroTitleA")} <span className="text-[#f5cc5d]">{t("marketing.societyHeroTitleB")}</span></>}
      description="Model United Nations at DTU. Debate in committee, learn through workshops, and help run DelTech MUN."
      photo={cohort}
      photoAlt={t("marketing.gallery.altCohort")}
      actions={<>
        <a href="#society-work" className={buttonVariants({ size: "lg", className: "rounded-full bg-[#f5cc5d] px-5 text-[#12392d] hover:bg-[#ffe088]" })}>Explore the society <ArrowDownRight /></a>
        {showTeam && <Link href="/team" className="inline-flex items-center gap-2 text-sm font-semibold underline decoration-[#f5cc5d] underline-offset-4">Meet the team <ArrowUpRight className="size-4" /></Link>}
      </>}
    />
  )
}
