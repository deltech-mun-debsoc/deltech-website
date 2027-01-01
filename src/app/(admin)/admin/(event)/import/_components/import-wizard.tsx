"use client"

import { useState } from "react"
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/utils"
import {
  mappedRowSchema,
  matchImportHeadings,
  suggestDelegateFileMapping,
  type ColumnMapping,
  type MappedRow,
  type ValidatedRow,
} from "@/lib/schemas/import"
import type { ImportFileLayout, ImportPresetRecord } from "../actions"
import { StepUpload } from "./step-upload"
import { StepMapping } from "./step-mapping"
import { StepPreview } from "./step-preview"
import { StepCommit } from "./step-commit"

export type WizardStep = "upload" | "mapping" | "preview" | "commit"

const STEPS: { key: WizardStep; label: string }[] = [
  { key: "upload",  label: "Upload"      },
  { key: "mapping", label: "Map columns" },
  { key: "preview", label: "Preview"     },
  { key: "commit",  label: "Import"      },
]

// Linked partner sheets start with their saved mapping.
export interface WizardStart {
  headers: string[]
  rows:    Record<string, string>[]
  mapping: ColumnMapping
}

interface Props {
  presets:        ImportPresetRecord[]
  committeeNames: string[]
  start?:         WizardStart
}

export function ImportWizard({ presets: initialPresets, committeeNames, start }: Props) {
  const [step,               setStep]               = useState<WizardStep>(start ? "mapping" : "upload")
  const [headers,            setHeaders]            = useState<string[]>(start?.headers ?? [])
  const [rawRows,            setRawRows]            = useState<Record<string, string>[]>(start?.rows ?? [])
  const [mapping,            setMapping]            = useState<ColumnMapping>(() => {
    if (!start) return {}
    const saved = Object.fromEntries(Object.entries(start.mapping).filter(([, heading]) => start.headers.includes(heading)))
    return { ...matchImportHeadings(start.headers), ...saved }
  })
  const [validated,          setValidated]          = useState<ValidatedRow[]>([])
  const [skipped,            setSkipped]            = useState<Set<number>>(new Set())
  const [defaultInstitution, setDefaultInstitution] = useState("")
  const [presets,            setPresets]            = useState(initialPresets)

  const [layout, setLayout] = useState<ImportFileLayout | null>(null)

  const currentIndex = STEPS.findIndex((item) => item.key === step)

  const handleParsed = (parsedHeaders: string[], parsedRows: Record<string, string>[], institution: string, detected: ImportFileLayout) => {
    setHeaders(parsedHeaders)
    setRawRows(parsedRows)
    setDefaultInstitution(institution)
    setLayout(detected)
    setMapping(suggestDelegateFileMapping(parsedHeaders, parsedRows))
    setValidated([])
    setSkipped(new Set())
    setStep("mapping")
  }

  // ── Inline row editing from preview ──────────────────────────────────────
  const handleRowUpdate = (index: number, field: keyof MappedRow, value: string) => {
    setValidated((prev) =>
      prev.map((row) => {
        if (row.index !== index) return row
        const updated: MappedRow = { ...row.mapped, [field]: value || undefined }
        const parse  = mappedRowSchema.safeParse(updated)
        const errors = parse.success ? [] : parse.error.issues.map((e) => e.message)
        return { ...row, mapped: updated, errors }
      }),
    )
  }

  const goNext = () => {
    const next = STEPS[currentIndex + 1]
    if (next) setStep(next.key)
  }
  const goBack = () => {
    const prev = STEPS[currentIndex - 1]
    if (prev) setStep(prev.key)
  }


  return (
    <div className="space-y-6">
      {/* Step indicator */}
      <div className="flex items-center gap-0">
        {STEPS.map((s, i) => {
          const done   = i < currentIndex
          const active = s.key === step
          const future = i > currentIndex
          return (
            <div key={s.key} className="flex flex-1 items-center">
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    done   && "bg-primary text-primary-foreground",
                    active && "bg-primary/10 text-primary ring-2 ring-primary",
                    future && "bg-muted text-muted-foreground",
                  )}
                >
                  {done ? "✓" : i + 1}
                </span>
                <span
                  className={cn(
                    "text-xs font-medium",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {s.label}
                </span>
              </div>
              {i < STEPS.length - 1 && (
                <Separator
                  orientation="horizontal"
                  className={cn("mx-3 flex-1", done ? "bg-primary/40" : "bg-border")}
                />
              )}
            </div>
          )
        })}
      </div>

      <div hidden={step !== "upload"}>
        <StepUpload onParsed={handleParsed} />
      </div>

      {step === "mapping" && layout && (
        <div className="space-y-1 rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm">
          <p className="font-medium">{[layout.worksheet, `Headings on row ${layout.headerRow}`, `${rawRows.length} rows to review`].filter(Boolean).join(" · ")}</p>
          {defaultInstitution && <p className="text-muted-foreground">Default institution is {defaultInstitution}.</p>}
          {layout.repeatedHeaders > 0 && <p className="text-muted-foreground">{layout.repeatedHeaders} repeated heading {layout.repeatedHeaders === 1 ? "row" : "rows"} skipped.</p>}
          {layout.ambiguousLayout && <p className="text-muted-foreground">Several worksheets look like delegate lists. Check this tab or go back to choose another.</p>}
          {!layout.headerDetected && <p className="text-muted-foreground">Check that this is the headings row. You can choose a different row before mapping.</p>}
        </div>
      )}

      {step === "mapping" && (
        <StepMapping
          headers={headers}
          rawRows={rawRows}
          mapping={mapping}
          presets={presets}
          defaultInstitution={defaultInstitution}
          onMappingChange={setMapping}
          onPresetsChange={setPresets}
          onBack={goBack}
          onNext={(m, v) => {
            setMapping(m)
            setValidated(v)
            setSkipped(new Set(v.filter((r) => r.skip).map((r) => r.index)))
            goNext()
          }}
        />
      )}

      {step === "preview" && (
        <StepPreview
          validated={validated}
          skipped={skipped}
          committeeNames={committeeNames}
          onSkipChange={setSkipped}
          onRowUpdate={handleRowUpdate}
          onBack={() => setStep("mapping")}
          onNext={() => goNext()}
        />
      )}

      {step === "commit" && (
        <StepCommit
          validated={validated}
          skipped={skipped}
          committeeNames={committeeNames}
          onBack={goBack}
        />
      )}
    </div>
  )
}
