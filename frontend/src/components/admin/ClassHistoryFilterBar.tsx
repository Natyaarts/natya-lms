"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowDownUp, CalendarRange, Loader2, Search, SlidersHorizontal, X } from "lucide-react";
import SearchSelect from "@/components/admin/SearchSelect";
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
  type HistoryBatch,
} from "@/lib/adminClassHistory";

const PANEL_KEY = "natya_history_filters_open";
const labelCls = "block text-[10px] font-semibold text-zinc-500 uppercase tracking-wider mb-1.5";
const controlCls =
  "w-full bg-black border rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#facc15] transition-colors";
const control = (active: boolean) => `${controlCls} ${active ? "border-[#facc15]/40 text-white" : "border-white/10 text-zinc-300"}`;

const optionLabel = (options: { value: string; label: string }[], v: string) => options.find((o) => o.value === v)?.label || v;

// Filters for the admin "Live class history" list. The list itself is
// filtered and paged on the server, so every completed class can be found.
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
  const [panelOpen, setPanelOpen] = useState(true);

  useEffect(() => {
    try {
      if (localStorage.getItem(PANEL_KEY) === "0") setPanelOpen(false);
    } catch {}
  }, []);
  const togglePanel = () => {
    setPanelOpen((open) => {
      try {
        localStorage.setItem(PANEL_KEY, open ? "0" : "1");
      } catch {}
      return !open;
    });
  };

  // Search is sent after a short pause in typing; every other filter at once.
  useEffect(() => {
    if (text === value.q) return;
    const t = setTimeout(() => onChange({ q: text }), 400);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  // Cleared from outside (Clear all, a chip): show it in the box too.
  useEffect(() => {
    setText((t) => (t === value.q ? t : value.q));
  }, [value.q]);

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
    const { sort } = value;
    onChange({ ...EMPTY_ADMIN_HISTORY_FILTERS, sort });
  };

  const active = activeFilterCount(value);
  const panelActive = [
    value.course, value.batch, value.teacher, value.mentor, value.provider, value.batchType,
  ].filter(Boolean).length
    + [value.recording !== "all", value.report !== "all", value.attendance !== "all", value.classType !== "all"].filter(Boolean).length;
  const range = describeDateRange(value);

  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (value.q.trim()) chips.push({ key: "q", label: `“${value.q.trim()}”`, clear: () => { setText(""); onChange({ q: "" }); } });
  if (range) chips.push({ key: "date", label: range, clear: () => onChange({ datePreset: "all", dateFrom: "", dateTo: "" }) });
  if (!panelOpen) {
    const pick = (key: keyof AdminHistoryFilters, label: string, empty: string) =>
      chips.push({ key, label, clear: () => set({ [key]: empty } as Partial<AdminHistoryFilters>) });
    if (value.course) pick("course", `Course: ${optionLabel(options.courses, value.course)}`, "");
    if (value.batch) pick("batch", options.batches.find((b) => b.value === value.batch)?.label || `Batch #${value.batch}`, "");
    if (value.teacher) pick("teacher", `Teacher: ${optionLabel(options.teachers, value.teacher)}`, "");
    if (value.mentor) pick("mentor", `Mentor: ${optionLabel(options.mentors, value.mentor)}`, "");
    if (value.provider) pick("provider", optionLabel(PROVIDER_OPTIONS, value.provider), "");
    if (value.recording !== "all") pick("recording", optionLabel(RECORDING_OPTIONS, value.recording), "all");
    if (value.report !== "all") pick("report", `Report: ${optionLabel(REPORT_OPTIONS, value.report)}`, "all");
    if (value.attendance !== "all") pick("attendance", optionLabel(ATTENDANCE_OPTIONS, value.attendance), "all");
    if (value.classType !== "all") pick("classType", optionLabel(CLASS_TYPE_OPTIONS, value.classType), "all");
    if (value.batchType) pick("batchType", `${optionLabel(BATCH_TYPE_OPTIONS, value.batchType)} batches`, "");
  }

  return (
    <div className="p-4 bg-[#121216] border-b border-white/[0.08] space-y-3" role="search" aria-label="Filter class history">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <span className={labelCls}>Search</span>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Class, course, teacher, mentor or batch #"
              className={`${control(!!value.q.trim())} pl-8 pr-8 placeholder-zinc-500`}
              aria-label="Search class history"
            />
            {text && (
              <button
                type="button"
                onClick={() => { setText(""); onChange({ q: "" }); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <label className="block w-[150px]">
          <span className={labelCls}><CalendarRange className="inline w-3 h-3 mr-1 -mt-0.5" />Date</span>
          <select
            value={value.datePreset}
            onChange={(e) => onChange({ datePreset: e.target.value as AdminHistoryFilters["datePreset"] })}
            className={control(value.datePreset !== "all")}
            aria-label="Date"
          >
            {DATE_PRESET_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>

        {value.datePreset === "custom" && (
          <>
            <label className="block w-[150px]">
              <span className={labelCls}>From</span>
              <input
                type="date"
                value={value.dateFrom}
                max={value.dateTo || undefined}
                onChange={(e) => onChange({ dateFrom: e.target.value })}
                className={control(!!value.dateFrom)}
                aria-label="From date"
              />
            </label>
            <label className="block w-[150px]">
              <span className={labelCls}>To</span>
              <input
                type="date"
                value={value.dateTo}
                min={value.dateFrom || undefined}
                onChange={(e) => onChange({ dateTo: e.target.value })}
                className={control(!!value.dateTo)}
                aria-label="To date"
              />
            </label>
          </>
        )}

        <label className="block w-[140px]">
          <span className={labelCls}><ArrowDownUp className="inline w-3 h-3 mr-1 -mt-0.5" />Sort</span>
          <select
            value={value.sort}
            onChange={(e) => onChange({ sort: e.target.value as AdminHistoryFilters["sort"] })}
            className={control(false)}
            aria-label="Sort"
          >
            {SORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>

        <button
          type="button"
          onClick={togglePanel}
          aria-expanded={panelOpen}
          className={`h-[34px] px-3.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
            panelOpen ? "bg-white/10 border-white/20 text-white" : "bg-white/5 border-white/10 text-zinc-300 hover:text-white hover:bg-white/10"
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" /> {panelOpen ? "Hide filters" : "More filters"}
          {panelActive > 0 && (
            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#facc15] text-black text-[10px] font-bold flex items-center justify-center">
              {panelActive}
            </span>
          )}
        </button>
      </div>

      {panelOpen && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
          <div>
            <span className={labelCls}>Course</span>
            <SearchSelect label="Course" value={value.course} options={options.courses} onChange={(v) => set({ course: v })} allLabel="All courses" searchPlaceholder="Search courses" />
          </div>
          <div>
            <span className={labelCls}>Batch</span>
            <SearchSelect label="Batch" value={value.batch} options={options.batches} onChange={(v) => set({ batch: v })} allLabel="All batches" searchPlaceholder="Search batch #, course or teacher" />
          </div>
          <div>
            <span className={labelCls}>Teacher</span>
            <SearchSelect label="Teacher" value={value.teacher} options={options.teachers} onChange={(v) => set({ teacher: v })} allLabel="All teachers" searchPlaceholder="Search teachers" />
          </div>
          <div>
            <span className={labelCls}>Mentor</span>
            <SearchSelect label="Mentor" value={value.mentor} options={options.mentors} onChange={(v) => set({ mentor: v })} allLabel="All mentors" searchPlaceholder="Search mentors" />
          </div>
          <label className="block">
            <span className={labelCls}>Provider</span>
            <select value={value.provider} onChange={(e) => set({ provider: e.target.value })} className={control(!!value.provider)} aria-label="Provider">
              {PROVIDER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Recording</span>
            <select value={value.recording} onChange={(e) => set({ recording: e.target.value as AdminHistoryFilters["recording"] })} className={control(value.recording !== "all")} aria-label="Recording">
              {RECORDING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Class report</span>
            <select value={value.report} onChange={(e) => set({ report: e.target.value as AdminHistoryFilters["report"] })} className={control(value.report !== "all")} aria-label="Class report">
              {REPORT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Attendance</span>
            <select value={value.attendance} onChange={(e) => set({ attendance: e.target.value as AdminHistoryFilters["attendance"] })} className={control(value.attendance !== "all")} aria-label="Attendance">
              {ATTENDANCE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Class type</span>
            <select value={value.classType} onChange={(e) => set({ classType: e.target.value as AdminHistoryFilters["classType"] })} className={control(value.classType !== "all")} aria-label="Class type">
              {CLASS_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Batch type</span>
            <select value={value.batchType} onChange={(e) => set({ batchType: e.target.value })} className={control(!!value.batchType)} aria-label="Batch type">
              {BATCH_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap text-[11px] text-zinc-400 min-h-[24px]" aria-live="polite">
        <span data-testid="history-total">
          {total === null ? (
            "Loading classes…"
          ) : (
            <>
              <span className="text-white font-semibold">{total.toLocaleString("en-IN")}</span> completed class{total === 1 ? "" : "es"}
            </>
          )}
        </span>
        {loading && total !== null && (
          <span className="inline-flex items-center gap-1 text-zinc-500"><Loader2 className="w-3 h-3 animate-spin" /> Updating…</span>
        )}
        {chips.map((c) => (
          <span key={c.key} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-white/5 border border-white/10 text-zinc-200">
            {c.label}
            <button type="button" onClick={c.clear} className="p-0.5 rounded text-zinc-500 hover:text-white" aria-label={`Remove filter ${c.label}`}>
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
        {active > 0 && (
          <button type="button" onClick={clearAll} className="ml-1 font-semibold text-[#facc15] hover:underline">
            Clear all filters
          </button>
        )}
      </div>
    </div>
  );
}
