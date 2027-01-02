import Link from "next/link";
import Image from "next/image";
import { buttonVariants } from "@/components/ui/button";
import { ARTICLES, ISSUE } from "@/content/newsletter/issue-01";
import { ArrowRight } from "lucide-react";
import { getContent } from "@/lib/settings";
import { prisma } from "@/lib/prisma"
import { currentEventScope } from "@/lib/event";
import { t } from "@/content/strings";
import { cn } from "@/lib/utils";
import { SocietyHero } from "./_components/society-hero";
import { ActiveEvent } from "./_components/active-event";
import { ConferenceCarousel } from "./_components/conference-carousel";
import { deriveEventState } from "@/lib/event-state";

const TYPE_LABEL: Record<string, string> = {
  STANDARD: t("marketing.committeeTypes.standard"),
  CRISIS: t("marketing.committeeTypes.crisis"),
  PRESS: t("marketing.committeeTypes.press"),
};

const ACTIVITIES = [
  { title: "marketing.activityWorkshops", body: "marketing.activityWorkshopsBody", href: null },
  { title: "marketing.activityIntra", body: "marketing.activityIntraBody", href: null },
  { title: "marketing.activityConference", body: "marketing.activityConferenceBody", href: null },
  { title: "marketing.activityDispatch", body: "marketing.activityDispatchBody", href: "/blog" },
] as const;

export default async function LandingPage() {
  const [content, committees, portfolioCounts] = await Promise.all([
    getContent(),
    prisma.committee.findMany({
      where: { isActive: true, ...(await currentEventScope()) },
      orderBy: { sortOrder: "asc" },
      select: {
        id: true,
        name: true,
        agenda: true,
        type: true,
        doubleDelegation: true,
      },
    }),
    // The public homepage is force-dynamic, so this ran on every visit. A
    // grouped count is a handful of rows instead of one per seat.
    prisma.portfolio.groupBy({
      by: ["committeeId", "status"],
      where: { committee: await currentEventScope() },
      _count: { _all: true },
    }),
  ]);

  const openByCommittee = new Map<string, number>();
  for (const g of portfolioCounts) {
    if (g.status !== "AVAILABLE") continue;
    openByCommittee.set(g.committeeId, (openByCommittee.get(g.committeeId) ?? 0) + g._count._all);
  }
  const eventState = deriveEventState(content);
  const sections = content.publicSections;
  const showCommittees = eventState.showEventHero && sections.committees && committees.length > 0;

  return (
    <div className="overflow-hidden">
      {eventState.showEventHero ? (
        <ActiveEvent content={content} acceptsRegistrations={eventState.acceptsRegistrations} />
      ) : (
        <SocietyHero showTeam={sections.team} />
      )}

      {showCommittees && <section className="border-b border-border/70 py-16 sm:py-20">
        <div className="section-shell">
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <h2 className="text-2xl font-semibold sm:text-3xl">{t("marketing.committeesTitle")}</h2>
            {sections.matrix && <Link href="/availability" className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline">
              {t("marketing.viewMatrix")}<ArrowRight className="size-4" />
            </Link>}
          </div>
          <ul className="mt-8 divide-y divide-border border-y border-border">
            {committees.map((committee) => {
              const open = openByCommittee.get(committee.id) ?? 0;
              return (
                <li key={committee.id} className="grid gap-2 py-5 sm:grid-cols-[14rem_1fr_auto] sm:items-baseline sm:gap-8">
                  <div>
                    <h3 className="text-lg font-semibold">{committee.name}</h3>
                    <p className="text-sm text-muted-foreground">
                      {TYPE_LABEL[committee.type]}
                      {committee.doubleDelegation ? " · " + t("marketing.doubleDelegation") : ""}
                    </p>
                  </div>
                  <p className="text-base leading-relaxed text-muted-foreground">
                    {committee.agenda || t("marketing.committeeBriefPending")}
                  </p>
                  {sections.matrix && <p className={cn("text-sm font-semibold tabular-nums", open > 0 ? "text-primary" : "text-muted-foreground")}>
                    {open > 0 ? t("marketing.openCount", { n: open }) : t("marketing.statusFull")}
                  </p>}
                </li>
              );
            })}
          </ul>
        </div>
      </section>}

      <section id="society-work" className="border-b border-border/70 py-24 sm:py-32">
        <div className="section-shell grid gap-12 lg:grid-cols-[0.85fr_1.15fr] lg:gap-20">
          <div>
            <p className="eyebrow">The society</p>
            <h2 className="mt-5 max-w-[12ch] font-display text-[clamp(2.75rem,5vw,5rem)] font-normal leading-[1.03] tracking-[-0.015em]">
              {t("marketing.activitiesTitle")}
            </h2>
          </div>
          <ol className="border-t border-foreground/20">
            {ACTIVITIES.filter((a) => a.href !== "/blog" || sections.dispatch).map((a) => (
              <li key={a.title} className="border-b border-foreground/20 py-6 sm:py-8">
                <div>
                  <h3 className="font-display text-3xl font-normal leading-tight">
                    {a.href ? <Link href={a.href} className="hover:text-primary">{t(a.title)} ↗</Link> : t(a.title)}
                  </h3>
                  <p className="mt-2 max-w-xl text-base leading-relaxed text-muted-foreground">{t(a.body)}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <ConferenceCarousel />

      <section id="newsletter" className="border-b border-border/70 py-24 sm:py-32">
        <div className="section-shell grid items-center gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:gap-20">
          <Link href="/newsletter" className="group block">
            <Image
              src={ISSUE.cover.thumb}
              width={600}
              height={849}
              alt={t("newsletter.coverAlt")}
              sizes="(min-width: 1024px) 420px, 90vw"
              className="mx-auto h-auto w-full max-w-sm shadow-xl ring-1 ring-foreground/10 transition-transform duration-300 group-hover:-rotate-1"
            />
          </Link>
          <div>
            <p className="eyebrow">{t("newsletter.homeEyebrow")}</p>
            <h2 className="display-section mt-5 max-w-[14ch]">{t("newsletter.homeTitle")}</h2>
            <p className="body-large mt-7 max-w-xl text-muted-foreground">{t("newsletter.homeBody")}</p>
            <ol className="mt-8 border-t border-foreground/20">
              {ARTICLES.map((article) => (
                <li key={article.slug} className="border-b border-foreground/20">
                  <Link href={`/newsletter/${article.slug}`} className="group flex items-baseline gap-4 py-4">
                    <span className="font-mono text-xs font-semibold text-primary">0{article.page}</span>
                    <span className="font-heading text-lg leading-snug group-hover:underline">{article.headline}</span>
                  </Link>
                </li>
              ))}
            </ol>
            <Link href="/newsletter" className={cn(buttonVariants({ size: "lg" }), "mt-9")}>
              {t("newsletter.homeCta")}
              <ArrowRight />
            </Link>
          </div>
        </div>
      </section>

      {sections.activeEvent && content.awards.length > 0 && (
        <section className="border-b border-border/70 py-16 sm:py-20">
          <div className="section-shell">
            <h2 className="text-2xl font-semibold sm:text-3xl">{t("marketing.awardsTitle")}</h2>
            <ul className="mt-6 flex flex-wrap gap-3">
              {content.awards.map((award) => (
                <li key={award} className="rounded-full border border-border px-4 py-2 text-base">{award}</li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {content.queryContacts.length > 0 && (
        <section className="py-16 sm:py-20">
          <div className="section-shell">
            <h2 className="text-2xl font-semibold sm:text-3xl">{t("marketing.contactsTitle")}</h2>
            <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {content.queryContacts.map((contact) => (
                <li key={contact.phone}>
                  <p className="font-semibold">{contact.name}</p>
                  <p className="text-sm text-muted-foreground">{contact.role}</p>
                  <a href={"tel:" + contact.phone} className="mt-1 inline-block font-mono text-sm tabular-nums text-primary hover:underline">
                    {contact.phone}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
