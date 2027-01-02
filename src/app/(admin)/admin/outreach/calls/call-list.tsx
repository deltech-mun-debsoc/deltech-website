"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { FileSpreadsheet, Phone } from "lucide-react"
import { toast } from "sonner"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { formatDateTime } from "@/lib/datetime"
import { CALL_COOLDOWN_HOURS, CALL_OUTCOMES, DEFAULT_CALL_COOLDOWN_HOURS, type OutreachImportRow } from "@/lib/outreach-calls"
import { finishOutreachCall, getOutreachCallHistory, importCallContacts, previewCallImport, startOutreachCall } from "./actions"

interface CallRow {
  id: string
  name: string
  phone: string
  institution: string | null
  source: string
  nextCallAt: string | null
  doNotCall: boolean
  ready: boolean
  resume: boolean
  lastCall: { caller: string; startedAt: string; outcome: string | null; note: string | null } | null
}

const selectClass = "h-9 rounded-md border border-input bg-background px-2 text-sm"

export function CallList({ rows, search, view }: { rows: CallRow[]; search: string; view: string }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [active, setActive] = useState<{ id: string; row: CallRow } | null>(null)
  const [outcome, setOutcome] = useState("no_answer")
  const [note, setNote] = useState("")
  const [cooldown, setCooldown] = useState<number>(DEFAULT_CALL_COOLDOWN_HOURS)
  const [draft, setDraft] = useState<{ rows: OutreachImportRow[]; invalid: number; filename: string } | null>(null)
  const [source, setSource] = useState("")
  const [history, setHistory] = useState<{ name: string; entries: Awaited<ReturnType<typeof getOutreachCallHistory>> } | null>(null)

  const begin = (row: CallRow) => startTransition(async () => {
    const result = await startOutreachCall(row.id)
    if (!result.success) {
      toast.error(result.error)
      router.refresh()
      return
    }
    setOutcome("no_answer")
    setNote("")
    setCooldown(DEFAULT_CALL_COOLDOWN_HOURS)
    setActive({ id: result.id, row })
    router.refresh()
  })

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <form action="/admin/outreach/calls" className="flex flex-wrap items-end gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="call-search">Search contacts</Label>
            <Input id="call-search" name="q" defaultValue={search} placeholder="Name, phone or source" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="call-filter">Status</Label>
            <select id="call-filter" name="view" defaultValue={view} className={selectClass}>
              <option value="all">All</option>
              <option value="ready">Ready to call</option>
              <option value="waiting">In progress or cooldown</option>
              <option value="blocked">Do not call</option>
            </select>
          </div>
          <Button type="submit" variant="outline">Apply</Button>
        </form>
        <div>
          <label className={buttonVariants({ variant: "outline", className: "cursor-pointer focus-within:ring-2 focus-within:ring-ring" })}>
            <FileSpreadsheet className="size-4" /> Import contacts
            <input type="file" className="sr-only" accept=".csv,.xlsx" disabled={pending} onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ""
              if (!file) return
              startTransition(async () => {
                const form = new FormData()
                form.set("file", file)
                const result = await previewCallImport(form)
                if (!result.success) {
                  toast.error(result.error)
                  return
                }
                setSource("")
                setDraft(result)
              })
            }} />
          </label>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="p-3">Contact</th><th className="p-3">Phone</th><th className="p-3">Source</th>
              <th className="p-3">Last call</th><th className="p-3">Latest note</th><th className="p-3">Next call</th><th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id} className="even:bg-muted/20">
                <td className="p-3"><p className="font-medium">{row.name}</p>{row.institution && <p className="text-xs text-muted-foreground">{row.institution}</p>}</td>
                <td className="p-3 tabular-nums">{row.phone}</td>
                <td className="p-3">{row.source}</td>
                <td className="p-3">
                  {row.lastCall ? (
                    <><p>{row.lastCall.outcome ? CALL_OUTCOMES[row.lastCall.outcome as keyof typeof CALL_OUTCOMES] : "Started"}</p>
                    <p className="text-xs text-muted-foreground">{formatDateTime(row.lastCall.startedAt)} · {row.lastCall.caller}</p></>
                  ) : "Never called"}
                </td>
                <td className="min-w-40 max-w-72 whitespace-normal p-3 text-xs text-muted-foreground">{row.lastCall?.note || "—"}</td>
                <td className="p-3">
                  {row.doNotCall ? <span className="rounded-full bg-red-500/10 px-2 py-1 text-red-700 dark:text-red-300">Do not call</span>
                    : row.ready ? <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-emerald-800 dark:text-emerald-300">Ready</span>
                    : row.nextCallAt && <span className="rounded-full bg-amber-500/10 px-2 py-1 text-amber-800 dark:text-amber-300">{formatDateTime(row.nextCallAt)}</span>}
                </td>
                <td className="p-3">
                  <div className="flex gap-2">
                    {(row.ready || row.resume) && <Button size="sm" onClick={() => begin(row)} disabled={pending}>{row.resume ? "Resume" : "Start call"}</Button>}
                    {row.lastCall && <Button size="sm" variant="outline" disabled={pending} onClick={() => startTransition(async () => {
                      setHistory({ name: row.name, entries: await getOutreachCallHistory(row.id) })
                    })}>History</Button>}
                  </div>
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="p-5 text-muted-foreground">No contacts match. Import a CSV or Excel sheet to add contacts.</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={!!draft} onOpenChange={(open) => { if (!open && !pending) setDraft(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Review contacts</DialogTitle>
            <DialogDescription>{draft?.filename} · {draft?.rows.length} ready · {draft?.invalid} missing a valid name or phone</DialogDescription>
          </DialogHeader>
          {draft && (
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault()
              startTransition(async () => {
                const result = await importCallContacts(draft.rows, source)
                if (!result.success) {
                  toast.error(result.error)
                  return
                }
                toast.success(`${result.added} added · ${result.duplicates} already on the call list.`)
                setDraft(null)
                router.refresh()
              })
            }}>
              <ul className="max-h-44 divide-y divide-border overflow-y-auto rounded-md border border-border text-sm">
                {draft.rows.map((row, index) => <li className="flex justify-between gap-3 px-3 py-2" key={index}><span>{row.name}</span><span className="text-muted-foreground">{row.phone}</span></li>)}
                {!draft.rows.length && <li className="px-3 py-2">Use one phone number per row in the Phone column.</li>}
              </ul>
              <div className="space-y-2">
                <Label htmlFor="call-source">Source</Label>
                <Input id="call-source" value={source} onChange={(event) => setSource(event.target.value)} placeholder="Last conference or prospective delegates" maxLength={160} required />
              </div>
              <p className="text-xs text-muted-foreground">Import people you are permitted to call. Existing call history and opt-outs stay in place.</p>
              <Button disabled={pending || !draft.rows.length || !source.trim()} type="submit">Confirm import</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!active} onOpenChange={(open) => { if (!open && !pending) setActive(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Call {active?.row.name}</DialogTitle>
            <DialogDescription>Starting a call holds the contact for two days. Log the outcome to adjust the cooldown or release the contact.</DialogDescription>
          </DialogHeader>
          {active && (
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault()
              startTransition(async () => {
                const result = await finishOutreachCall(active.id, { outcome, note, cooldown })
                if (!result.success) {
                  toast.error(result.error)
                  return
                }
                toast.success("Call logged.")
                setActive(null)
                router.refresh()
              })
            }}>
              <a href={`tel:${active.row.phone}`} className={buttonVariants({ variant: "outline" })}><Phone className="size-4" /> {active.row.phone}</a>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-2">
                  <Label htmlFor="call-outcome">Outcome</Label>
                  <select id="call-outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)} className={selectClass}>
                    {Object.entries(CALL_OUTCOMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                {!["do_not_call", "wrong_number", "not_called"].includes(outcome) && (
                  <div className="grid gap-2">
                    <Label htmlFor="call-cooldown">Cooldown</Label>
                    <select id="call-cooldown" value={cooldown} onChange={(event) => setCooldown(Number(event.target.value))} className={selectClass}>
                      {CALL_COOLDOWN_HOURS.map((hours) => <option value={hours} key={hours}>{hours / 24} {hours === 24 ? "day" : "days"}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="call-note">Note (optional)</Label>
                <Textarea id="call-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} rows={3} />
              </div>
              <Button type="submit" disabled={pending}>Log call</Button>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!history} onOpenChange={(open) => { if (!open) setHistory(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{history?.name}</DialogTitle>
            <DialogDescription>Recent calls and outcomes</DialogDescription>
          </DialogHeader>
          <ul className="max-h-80 divide-y divide-border overflow-y-auto text-sm">
            {history?.entries.map((entry) => (
              <li className="space-y-1 py-3" key={entry.id}>
                <p className="font-medium">{entry.outcome}</p>
                <p className="break-words text-xs text-muted-foreground">{formatDateTime(entry.startedAt)} · {entry.caller}</p>
                {entry.note && <p>{entry.note}</p>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  )
}
