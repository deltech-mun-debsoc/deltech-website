import Link from "next/link"
import { PageHeader } from "@/app/(admin)/_components/page-header"
import { buttonVariants } from "@/components/ui/button"
import type { Prisma } from "@/generated/prisma/client"
import { requireStaff } from "@/lib/authz"
import { prisma } from "@/lib/prisma"
import { CallList } from "./call-list"

const PAGE_SIZE = 50
const PATH = "/admin/outreach/calls"

export default async function OutreachCallsPage({ searchParams }: { searchParams: Promise<{ q?: string; view?: string; page?: string }> }) {
  const session = await requireStaff()
  const { q = "", view = "all", page: rawPage } = await searchParams
  const search = q.trim().slice(0, 160)
  const phone = search.replace(/\D/g, "")
  const page = Math.max(1, Math.min(10_000, Number.parseInt(rawPage ?? "", 10) || 1))
  const now = new Date()
  const where: Prisma.OutreachContactWhereInput = {
    AND: [
      search ? { OR: [
        { name: { contains: search, mode: "insensitive" } },
        { institution: { contains: search, mode: "insensitive" } },
        { source: { contains: search, mode: "insensitive" } },
        ...(phone ? [{ phone: { contains: phone } }] : []),
      ] } : {},
      view === "ready" ? { doNotCall: false, OR: [{ nextCallAt: null }, { nextCallAt: { lte: now } }] } : {},
      view === "waiting" ? { doNotCall: false, nextCallAt: { gt: now } } : {},
      view === "blocked" ? { doNotCall: true } : {},
    ],
  }
  const [contacts, total] = await Promise.all([
    prisma.outreachContact.findMany({
      where,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { calls: { orderBy: { startedAt: "desc" }, take: 1, select: { caller: true, startedAt: true, outcome: true } } },
    }),
    prisma.outreachContact.count({ where }),
  ])
  const pageLink = (next: number) => `${PATH}?${new URLSearchParams({ q: search, view, page: String(next) })}`

  return (
    <div className="space-y-6">
      <PageHeader title="Outreach call list" description={`${total} ${total === 1 ? "contact" : "contacts"}. Staff share the same call history and cooldowns.`} />
      <CallList search={search} view={view} rows={contacts.map(({ calls, nextCallAt, createdAt: _createdAt, ...contact }) => ({
        ...contact,
        nextCallAt: nextCallAt?.toISOString() ?? null,
        ready: !contact.doNotCall && (!nextCallAt || nextCallAt <= now),
        resume: !contact.doNotCall && !!nextCallAt && nextCallAt > now && !!calls[0] &&
          !calls[0].outcome && calls[0].caller === session.user?.email,
        lastCall: calls[0] ? { ...calls[0], startedAt: calls[0].startedAt.toISOString() } : null,
      }))} />
      <nav className="flex gap-2" aria-label="Call list pages">
        {page > 1 && <Link href={pageLink(page - 1)} className={buttonVariants({ variant: "outline" })}>Previous</Link>}
        {page * PAGE_SIZE < total && <Link href={pageLink(page + 1)} className={buttonVariants({ variant: "outline" })}>Next</Link>}
      </nav>
    </div>
  )
}
