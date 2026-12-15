"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowDownUp, Loader2, Search, SlidersHorizontal, X } from "lucide-react";
import { ChoiceChips, FilterPill, OptionList, type PillOption } from "@/components/admin/FilterPill";
import {
  ATTENDANCE_OPTIONS,
  BATCH_TYPE_OPTIONS,
  CLASS_TYPE_OPTIONS,
  DATE_PRESET_OPTIONS,
  EMPTY_ADMIN_HISTORY_FILTERS,
  PROVIDER_OPTIONS,
  RECORDING_OPTIONS,
  REPORT_OPTIONS,
  SORT_OPTIONS,
  activeFilterCount,
  describeDateRange,
  historyPickerOptions,
  type AdminHistoryFilters,
  type DatePreset,
  type HistoryBatch,
} from "@/lib/adminClassHistory";

const labelOf = (options: PillOption[], v: string) => options.find((o) => o.value === v)?.label || v;
// Every option list starts with its "all" choice; in panels it reads "Any".
const withAny = (options: PillOption[], any = "Any") => options.map((o, i) => (i === 0 ? { ...o, label: any } : o));
const withoutAll = (options: PillOption[]) => options.slice(1);

function PanelSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-semibold text-zinc-500 mb-2">{label}</p>
      {children}
    </div>
  );
}

// Date panel: quick ranges (with their actual dates) and a custom From / To.
function DatePanel({
  value,
  onChange,
  close,
}: {
  value: AdminHistoryFilters;
  onChange: (patch: Partial<AdminHistoryFilters>) => void;
  close: () => void;
}) {
  const [from, setFrom] = useState(value.datePreset === "custom" ? value.dateFrom : "");
  const [to, setTo] = useState(value.datePreset === "custom" ? value.dateTo : "");
  const presets = DATE_PRESET_OPTIONS.filter((o) => o.value !== "all" && o.value !== "custom").map((o) => ({
    value: o.value,
    label: o.label,
    hint: describeDateRange({ ...EMPTY_ADMIN_HISTORY_FILTERS, datePreset: o.value }),
  }));
  const isPreset = value.datePreset !== "all" && value.datePreset !== "custom";
  const field =
    "w-full h-8 px-2 bg-black border border-white/10 rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-[#facc15]";
  return (
    <div>
      <OptionList
        label="Date range"
        options={presets}
        value={isPreset ? value.datePreset : ""}
        onSelect={(v) => {
          onChange({ datePreset: v as DatePreset, dateFrom: "", dateTo: "" });
          close();
        }}
      />
      <div className="border-t border-white/[0.06] p-3 space-y-2.5">
        <p className="text-[11px] font-semibold text-zinc-500">Custom range</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="block text-[10px] text-zinc-500 mb-1">From</span>
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={field} aria-label="From date" />
          </label>
          <label className="block">
            <span className="block text-[10px] text-zinc-500 mb-1">To</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={field} aria-label="To date" />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2 pt-0.5">
          {value.datePreset !== "all" ? (
            <button
              type="button"
              onClick={() => {
                onChange({ datePreset: "all", dateFrom: "", dateTo: "" });
                close();
              }}
              className="text-xs text-zinc-400 hover:text-zinc-100"
            >
              Clear dates
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            disabled={!from && !to}
            onClick={() => {
              onChange({ datePreset: "custom", dateFrom: from, dateTo: to });
              close();
            }}
            className="h-8 px-3.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black text-xs font-semibold disabled:opacity-40 disabled:pointer-events-none"
          >
            Apply range
          </button>
        </div>
      </div>
    </div>
  );
}

// Filters for the admin "Live class history" list: a search box and one pill
// per filter. The list itself is filtered and paged on the server.
export default function ClassHistoryFilterBar({
  value,
  onChange,
  batches,
  total,
  loading,
}: {
  value: AdminHistoryFilters;
  onChange: (patch: Partial<AdminHistoryFilters>) => void;
  batches: HistoryBatch[];
  total: number | null;
  loading: boolean;
}) {
  const [text, setText] = useState(value.q);
  // Changed from outside (Clear all): show it in the box too.
  const [seenQ, setSeenQ] = useState(value.q);
  if (value.q !== seenQ) {
    setSeenQ(value.q);
    setText(value.q);
  }

  // Search is sent after a short pause in typing; every other filter at once.
  useEffect(() => {
    if (text === value.q) return;
    const t = setTimeout(() => onChange({ q: text }), 400);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => historyPickerOptions(batches, value), [batches, value]);

  // Changing course / teacher / mentor / batch type drops a chosen batch that no longer fits.
  const set = (patch: Partial<AdminHistoryFilters>) => {
    const next = { ...value, ...patch };
    if (next.batch && !("batch" in patch)) {
      const fits = historyPickerOptions(batches, next).batches.some((b) => b.value === next.batch);
      if (!fits) patch = { ...patch, batch: "" };
    }
    onChange(patch);
  };

  const clearAll = () => {
    setText("");
    onChange({ ...EMPTY_ADMIN_HISTORY_FILTERS, sort: value.sort });
  };

  const active = activeFilterCount(value);
  const dateLabel =
    value.datePreset === "custom"
      ? describeDateRange(value)
      : value.datePreset !== "all"
        ? labelOf(DATE_PRESET_OPTIONS, value.datePreset)
        : "";

  const resetMore = () =>
    set({ mentor: "", provider: "", attendance: "all", classType: "all", batchType: "" });

  const morePanel = (close: () => void) => (
    <div className="p-4 space-y-4">
      <PanelSection label="Mentor">
        <select
          value={value.mentor}
          onChange={(e) => set({ mentor: e.target.value })}
          aria-label="Mentor"
          className="w-full h-8 px-2 bg-black border border-white/10 rounded-lg text-xs text-zinc-100 focus:outline-none focus:border-[#facc15]"
        >
          <option value="">Any mentor</option>
          {options.mentors.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      </PanelSection>
      <PanelSection label="Provider">
        <ChoiceChips label="Provider" options={withAny(PROVIDER_OPTIONS)} value={value.provider} onChange={(v) => set({ provider: v })} />
      </PanelSection>
      <PanelSection label="Attendance">
        <ChoiceChips label="Attendance" options={withAny(ATTENDANCE_OPTIONS)} value={value.attendance} onChange={(v) => set({ attendance: v as AdminHistoryFilters["attendance"] })} />
      </PanelSection>
      <PanelSection label="Class type">
        <ChoiceChips label="Class type" options={withAny(CLASS_TYPE_OPTIONS, "All")} value={value.classType} onChange={(v) => set({ classType: v as AdminHistoryFilters["classType"] })} />
      </PanelSection>
      <PanelSection label="Batch type">
        <ChoiceChips label="Batch type" options={withAny(BATCH_TYPE_OPTIONS)} value={value.batchType} onChange={(v) => set({ batchType: v })} />
      </PanelSection>
      <div className="flex items-center justify-between pt-3 border-t border-white/[0.06]">
        <button type="button" onClick={resetMore} className="text-xs text-zinc-400 hover:text-zinc-100">
          Reset these
        </button>
        <button type="button" onClick={close} className="h-8 px-3.5 rounded-lg bg-white/10 hover:bg-white/15 text-zinc-100 text-xs font-semibold">
          Done
        </button>
      </div>
    </div>
  );

  // Filters from "More filters" that are set get their own pill, so they stay visible.
  const extra: { key: string; label: string; value: string; clear: Partial<AdminHistoryFilters> }[] = [];
  if (value.mentor) extra.push({ key: "mentor", label: "Mentor", value: labelOf(options.mentors, value.mentor), clear: { mentor: "" } });
  if (value.provider) extra.push({ key: "provider", label: "Provider", value: labelOf(PROVIDER_OPTIONS, value.provider), clear: { provider: "" } });
  if (value.attendance !== "all") extra.push({ key: "attendance", label: "Attendance", value: labelOf(ATTENDANCE_OPTIONS, value.attendance), clear: { attendance: "all" } });
  if (value.classType !== "all") extra.push({ key: "classType", label: "Class type", value: labelOf(CLASS_TYPE_OPTIONS, value.classType), clear: { classType: "all" } });
  if (value.batchType) extra.push({ key: "batchType", label: "Batch type", value: labelOf(BATCH_TYPE_OPTIONS, value.batchType), clear: { batchType: "" } });

  return (
    <div className="px-4 py-3.5 bg-[#121216] border-b border-white/[0.08] space-y-2.5" role="search" aria-label="Filter class history">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72 xl:w-80">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Search class, course, teacher or batch #"
            aria-label="Search class history"
            className={`w-full h-9 pl-9 pr-8 bg-black border rounded-lg text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15] transition-colors ${
              value.q.trim() ? "border-[#facc15]/40" : "border-white/10"
            }`}
          />
          {text && (
            <button
              type="button"
              onClick={() => {
                setText("");
                onChange({ q: "" });
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <FilterPill
          label="Date"
          valueLabel={dateLabel}
          title={describeDateRange(value) || undefined}
          onClear={() => onChange({ datePreset: "all", dateFrom: "", dateTo: "" })}
          width={300}
        >
          {(close) => <DatePanel value={value} onChange={onChange} close={close} />}
        </FilterPill>

        <FilterPill label="Course" valueLabel={value.course ? labelOf(options.courses, value.course) : null} onClear={() => set({ course: "" })}>
          {(close) => (
            <OptionList
              label="Course"
              options={options.courses}
              value={value.course}
              allLabel="All courses"
              searchPlaceholder="Search courses"
              onSelect={(v) => {
                set({ course: v });
                close();
              }}
            />
          )}
        </FilterPill>

        <FilterPill
          label="Batch"
          valueLabel={value.batch ? options.batches.find((b) => b.value === value.batch)?.label || `Batch #${value.batch}` : null}
          onClear={() => set({ batch: "" })}
          width={320}
        >
          {(close) => (
            <OptionList
              label="Batch"
              options={options.batches}
              value={value.batch}
              allLabel="All batches"
              searchPlaceholder="Search batch #, course or teacher"
              onSelect={(v) => {
                set({ batch: v });
                close();
              }}
            />
          )}
        </FilterPill>

        <FilterPill label="Teacher" valueLabel={value.teacher ? labelOf(options.teachers, value.teacher) : null} onClear={() => set({ teacher: "" })}>
          {(close) => (
            <OptionList
              label="Teacher"
              options={options.teachers}
              value={value.teacher}
              allLabel="All teachers"
              searchPlaceholder="Search teachers"
              onSelect={(v) => {
                set({ teacher: v });
                close();
              }}
            />
          )}
        </FilterPill>

        <FilterPill
          label="Recording"
          valueLabel={value.recording !== "all" ? labelOf(RECORDING_OPTIONS, value.recording) : null}
          onClear={() => set({ recording: "all" })}
          width={220}
        >
          {(close) => (
            <OptionList
              label="Recording"
              options={withoutAll(RECORDING_OPTIONS)}
              value={value.recording === "all" ? "" : value.recording}
              allLabel="Any recording"
              onSelect={(v) => {
                set({ recording: (v || "all") as AdminHistoryFilters["recording"] });
                close();
              }}
            />
          )}
        </FilterPill>

        <FilterPill
          label="Report"
          valueLabel={value.report !== "all" ? labelOf(REPORT_OPTIONS, value.report) : null}
          onClear={() => set({ report: "all" })}
          width={240}
        >
          {(close) => (
            <OptionList
              label="Class report"
              options={withoutAll(REPORT_OPTIONS)}
              value={value.report === "all" ? "" : value.report}
              allLabel="Any report"
              onSelect={(v) => {
                set({ report: (v || "all") as AdminHistoryFilters["report"] });
                close();
              }}
            />
          )}
        </FilterPill>

        {extra.map((x) => (
          <FilterPill key={x.key} label={x.label} valueLabel={x.value} onClear={() => set(x.clear)} width={360} panelLabel="More filters">
            {morePanel}
          </FilterPill>
        ))}

        <FilterPill label="More filters" icon={<SlidersHorizontal className="w-3.5 h-3.5" />} width={360} panelLabel="More filters">
          {morePanel}
        </FilterPill>

        <div className="ml-auto">
          <FilterPill
            label="Sort"
            valueLabel={labelOf(SORT_OPTIONS, value.sort)}
            variant="plain"
            icon={<ArrowDownUp className="w-3.5 h-3.5" />}
            width={200}
            align="right"
          >
            {(close) => (
              <OptionList
                label="Sort"
                options={SORT_OPTIONS}
                value={value.sort}
                onSelect={(v) => {
                  onChange({ sort: v as AdminHistoryFilters["sort"] });
                  close();
                }}
              />
            )}
          </FilterPill>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap text-[11px] text-zinc-500 min-h-[18px]" aria-live="polite">
        <span data-testid="history-total">
          {total === null ? (
            "Loading classes…"
          ) : (
            <>
              <span className="text-zinc-200 font-semibold">{total.toLocaleString("en-IN")}</span> completed class{total === 1 ? "" : "es"}
            </>
          )}
        </span>
        {loading && total !== null && (
          <span className="inline-flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Updating…</span>
        )}
        {active > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>{active} filter{active === 1 ? "" : "s"} applied</span>
            <button type="button" onClick={clearAll} className="font-semibold text-[#facc15] hover:underline">
              Clear all filters
            </button>
          </>
        )}
      </div>
    </div>
  );
}
