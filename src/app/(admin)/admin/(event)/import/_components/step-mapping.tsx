"use client"

import { useState, useTransition } from "react"
import { Save, Trash2, Sparkles, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { toast } from "sonner"
import {
  IMPORT_FIELDS,
  applyMapping,
  type ColumnMapping,
  type ValidatedRow,
  validatedFromCleaned,
} from "@/lib/schemas/import"

import type { ImportPresetRecord } from "../actions"
import { saveImportPreset, deleteImportPreset } from "../actions"
import { suggestImportMapping, prepareImportReview } from "../actions-ai"
import { Checkbox } from "@/components/ui/checkbox"

const NONE_SENTINEL = "__none__"

interface Props {
  headers:            string[]
  rawRows:            Record<string, string>[]
  mapping:            ColumnMapping
  presets:            ImportPresetRecord[]
  defaultInstitution: string
  onMappingChange:    (m: ColumnMapping) => void
  onPresetsChange:    (p: ImportPresetRecord[]) => void
  onBack:             () => void
  onNext:             (mapping: ColumnMapping, validated: ValidatedRow[]) => void
}

export function StepMapping({
  headers,
  rawRows,
  mapping,
  presets,
  defaultInstitution,
  onMappingChange,
  onPresetsChange,
  onBack,
  onNext,
}: Props) {
  const [presetName,    setPresetName]    = useState("")
  const [presetPartner, setPresetPartner] = useState("")
  const [saving,        startSave]        = useTransition()
  const [deleting,      startDelete]      = useTransition()
  const [aiSuggesting,  startAiSuggest]   = useTransition()
  const [proceeding,    startProceed]     = useTransition()
  const [suggestCommittees, setSuggestCommittees] = useState(false)

  const setField = (key: keyof ColumnMapping, col: string) => {
    onMappingChange({ ...mapping, [key]: col === NONE_SENTINEL ? undefined : col })
  }

  const chosen = Object.values(mapping).filter(Boolean)
  const repeated = new Set(chosen.filter((heading, index) => chosen.indexOf(heading) !== index))
  const requiredMapped = IMPORT_FIELDS
    .filter((f) => f.required)
    .every((f) => headers.includes(mapping[f.key] ?? ""))

  const withSuggestedColumns = async () => {
    const result = await suggestImportMapping(headers)
    if (!result.success || !result.mapping) {
      toast.info(result.error ?? "AI suggestions are unavailable.")
      return mapping
    }
    const next = { ...mapping }
    for (const { key } of IMPORT_FIELDS) {
      const column = result.mapping[key]
      if (column && !next[key] && !Object.values(next).includes(column)) next[key] = column
    }
    return next
  }

  const handleAISuggest = () => startAiSuggest(async () => {
    onMappingChange(await withSuggestedColumns())
  })

  const review = (automatic: boolean) => startProceed(async () => {
    const next = automatic ? await withSuggestedColumns() : mapping
    onMappingChange(next)
    const ready = IMPORT_FIELDS.every(({ key, required }) => !required || headers.includes(next[key] ?? ""))
    if (!ready) {
      toast.info("Choose the name and email columns to continue.")
      return
    }
    const rows = rawRows.map((row) => applyMapping(row, next, defaultInstitution))
    const result = await prepareImportReview(rows, automatic || suggestCommittees)
    if (!result.cleaned) {
      toast.error(result.error ?? "Could not prepare the review.")
      return
    }
    if (result.warning) toast.warning(result.warning)
    onNext(next, validatedFromCleaned(result.cleaned, rawRows))
  })

  // ── Presets ───────────────────────────────────────────────────────────────
  const handleLoadPreset = (id: string) => {
    const preset = presets.find((p) => p.id === id)
    if (preset) {
      onMappingChange(Object.fromEntries(Object.entries(preset.mapping).filter(([, header]) => headers.includes(header))))
      setPresetName(preset.name)
      setPresetPartner(preset.partner ?? "")
      toast.success(`Loaded preset "${preset.name}"`)
    }
  }

  const handleSavePreset = () => {
    if (!presetName.trim()) { toast.error("Enter a preset name."); return }
    startSave(async () => {
      const result = await saveImportPreset(presetName.trim(), presetPartner.trim(), mapping)
      if (!result.success || !result.preset) { toast.error(result.error ?? "Save failed."); return }
      const saved = result.preset
      onPresetsChange([...presets.filter((p) => p.id !== saved.id), saved])
      toast.success(`Preset "${saved.name}" saved.`)
    })
  }

  const handleDeletePreset = (id: string, name: string) => {
    startDelete(async () => {
      await deleteImportPreset(id)
      onPresetsChange(presets.filter((p) => p.id !== id))
      toast.success(`Preset "${name}" deleted.`)
    })
  }

  const samples = rawRows.slice(0, 3)

  return (
    <div className="rounded-xl border border-border bg-card p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 p-4">
        <div>
          <p className="text-sm font-medium">Prepare the review automatically</p>
          <p className="text-xs text-muted-foreground">Use AI for missing headings and committee matches, then check the draft rows.</p>
        </div>
        <Button size="sm" variant="outline" disabled={proceeding || aiSuggesting || repeated.size > 0} onClick={() => review(true)}>
          <Sparkles /> Auto-prepare review
        </Button>
      </div>
      {/* Presets */}
      {presets.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-muted-foreground">
            Saved presets
          </p>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <div
                key={p.id}
                className="flex items-center gap-1 rounded-md border border-border bg-muted/40 pl-3 pr-1 py-1"
              >
                <button
                  className="text-xs font-medium text-foreground hover:text-primary"
                  onClick={() => handleLoadPreset(p.id)}
                  disabled={aiSuggesting || proceeding}
                >
                  {p.name}
                  {p.partner && (
                    <span className="ml-1 text-muted-foreground">({p.partner})</span>
                  )}
                </button>
                <button
                  className="ml-1 rounded p-0.5 text-muted-foreground hover:text-destructive"
                  onClick={() => handleDeletePreset(p.id, p.name)}
                  disabled={deleting}
                  title="Delete preset"
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))}
          </div>
          <Separator />
        </div>
      )}

      {/* Column mapping */}
      <div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-muted-foreground">
              Column mapping
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Match the required fields below. AI suggestions use column headings only.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleAISuggest}
            disabled={aiSuggesting || proceeding}
          >
            {aiSuggesting ? (
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
            ) : (
              <Sparkles className="mr-1.5 size-3.5" />
            )}
            {aiSuggesting ? "Detecting…" : "Suggest matches with AI"}
          </Button>
        </div>
        {/* x-auto, not hidden: on a narrow screen a clipped mapping table hides the
            column being matched, with no way to reach it. */}
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="py-2 pl-4 pr-2 text-left text-xs font-medium text-muted-foreground">
                  Our field
                </th>
                <th className="px-2 py-2 text-left text-xs font-medium text-muted-foreground">
                  Their column
                </th>
                <th className="px-4 py-2 text-left text-xs font-medium text-muted-foreground">
                  Sample values
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {IMPORT_FIELDS.map((field) => {
                const selected   = mapping[field.key]
                const values = selected ? samples.map((row) => row[selected] ?? "") : []
                return (
                  <tr key={field.key} className="bg-card">
                    <td className="py-2.5 pl-4 pr-2">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{field.label}</span>
                        {field.required && (
                          <Badge variant="secondary" className="text-[10px]">required</Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2">
                      <Select
                        items={[{ value: NONE_SENTINEL, label: "Skip" }, ...headers.map((h) => ({ value: h, label: h }))]}
                        value={selected ?? NONE_SENTINEL}
                        disabled={aiSuggesting || proceeding}
                        onValueChange={(v) => { if (v !== null) setField(field.key, v) }}
                      >
                        <SelectTrigger className="h-8 w-48 text-xs">
                          <SelectValue placeholder="Skip" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE_SENTINEL} className="text-xs text-muted-foreground">
                            Skip
                          </SelectItem>
                          {headers.map((h) => (
                            <SelectItem key={h} value={h} className="text-xs">{h}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="px-4 py-2">
                      {values.length ? (
                        <ul className="space-y-1 text-xs">
                          {values.map((value, index) => <li className="max-w-80 truncate" key={index} title={value}>{value || <span className="text-muted-foreground">(empty)</span>}</li>)}
                        </ul>
                      ) : (
                        <span className="text-xs text-muted-foreground">-</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Save as preset */}
      <div className="space-y-2 rounded-lg border border-dashed border-border p-4">
        <p className="text-xs font-semibold text-muted-foreground">
          Save as preset
        </p>
        <div className="flex gap-2">
          <Input
            placeholder="Preset name (e.g. NITI Aayog MUN)"
            className="h-8 text-xs"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
          />
          <Input
            placeholder="College (optional)"
            className="h-8 w-36 text-xs"
            value={presetPartner}
            onChange={(e) => setPresetPartner(e.target.value)}
          />
          <Button size="sm" variant="outline" onClick={handleSavePreset} disabled={saving}>
            <Save className="mr-1.5 size-3.5" />
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>

      {repeated.size > 0 && (
        <p role="status" className="text-sm text-destructive">Use each column once. Check {Array.from(repeated).join(", ")}.</p>
      )}
      <label className="flex items-start gap-3 rounded-lg border border-border bg-muted/30 p-4">
        <Checkbox checked={suggestCommittees} onCheckedChange={setSuggestCommittees} disabled={proceeding} className="mt-0.5" />
        <span className="space-y-1">
          <span className="block text-sm font-medium">Suggest matches for unfamiliar committee names</span>
          <span className="block text-xs text-muted-foreground">
            AI receives the unmatched committee answers and offers suggestions for you to accept in the preview.
          </span>
        </span>
      </label>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <Button variant="ghost" onClick={onBack} disabled={proceeding || aiSuggesting}>← Back</Button>
        <Button onClick={() => review(false)} disabled={!requiredMapped || repeated.size > 0 || proceeding || aiSuggesting}>
          {proceeding ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" />
              Preparing preview…
            </>
          ) : (
            <>Preview {rawRows.length} rows →</>
          )}
        </Button>
      </div>
    </div>
  )
}
