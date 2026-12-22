"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BadgeCheck,
  Check,
  Image as ImageIcon,
  Loader2,
  Palette,
  PenLine,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  Type,
  Upload,
} from "lucide-react";
import CertificateRenderer, {
  BORDERS,
  CertificateTemplateData,
  DEFAULT_LOGO,
  DEFAULT_TEMPLATE,
  NAME_FONTS,
  PLACEHOLDERS,
  SIGNATURE_FONTS,
  THEMES,
} from "@/components/CertificateRenderer";
import {
  DesignCourse,
  designOnly,
  fetchDesign,
  fetchDesignCourses,
  pictureToDataUrl,
  removeCourseDesign,
  saveDesign,
} from "@/lib/certificateDesignApi";

type Section = "wording" | "look" | "logos" | "signatures" | "details";

const SECTIONS: { id: Section; label: string; icon: typeof Type }[] = [
  { id: "wording", label: "Wording", icon: Type },
  { id: "look", label: "Look", icon: Palette },
  { id: "logos", label: "Logos", icon: ImageIcon },
  { id: "signatures", label: "Signatures", icon: PenLine },
  { id: "details", label: "Seal & details", icon: BadgeCheck },
];

const ACCENTS = ["", "#A4802F", "#B08A3E", "#8C6A1F", "#7A1F2B", "#16213A", "#1F5F4A"];

const input =
  "w-full bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-xs font-semibold text-zinc-300">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-zinc-500">{hint}</span>}
    </label>
  );
}

function Choice<T extends string>({
  value, options, onChange, ariaLabel,
}: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; ariaLabel: string }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
            value === o.id ? "bg-[#facc15] text-black border-[#facc15]" : "border-white/10 text-zinc-300 hover:border-white/30"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4 py-2 cursor-pointer">
      <span>
        <span className="block text-sm text-zinc-200">{label}</span>
        {hint && <span className="block text-[11px] text-zinc-500">{hint}</span>}
      </span>
      <input type="checkbox" className="sr-only peer" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-zinc-700 transition-colors peer-checked:bg-[#facc15] after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:after:translate-x-4" />
    </label>
  );
}

function PictureField({
  label, hint, value, onChange, maxW, maxH, emptyText, checker,
}: {
  label: string; hint?: string; value?: string; onChange: (v: string) => void;
  maxW: number; maxH: number; emptyText: string; checker?: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pick = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      onChange(await pictureToDataUrl(file, maxW, maxH));
    } catch (e) {
      setError(e instanceof Error ? e.message : "This picture could not be used.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  return (
    <div className="space-y-1.5">
      <span className="text-xs font-semibold text-zinc-300">{label}</span>
      <div className="flex items-center gap-3">
        <div
          className={`h-16 w-28 shrink-0 rounded-lg border border-white/10 flex items-center justify-center overflow-hidden ${
            checker ? "bg-[repeating-conic-gradient(#e4e4e7_0%_25%,#ffffff_0%_50%)] bg-[length:12px_12px]" : "bg-white"
          }`}
        >
          {value ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value} alt="" className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="text-[10px] text-zinc-500 text-center px-2">{emptyText}</span>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 text-xs font-semibold text-zinc-200 hover:border-white/30 disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            {value ? "Replace" : "Upload"}
          </button>
          {value && (
            <button
              type="button"
              onClick={() => onChange("")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-zinc-400 hover:text-red-400"
            >
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml"
          className="hidden"
          aria-label={`Upload ${label}`}
          onChange={(e) => pick(e.target.files?.[0])}
        />
      </div>
      {error && <span className="block text-[11px] text-red-400">{error}</span>}
      {hint && !error && <span className="block text-[11px] text-zinc-500">{hint}</span>}
    </div>
  );
}

function Placeholders({ onInsert }: { onInsert: (key: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-zinc-500">Insert:</span>
      {PLACEHOLDERS.map((p) => (
        <button
          key={p.key}
          type="button"
          onClick={() => onInsert(p.key)}
          className="px-2 py-0.5 rounded-md border border-white/10 text-[11px] text-zinc-300 hover:border-[#facc15]/60 hover:text-white"
          title={`Adds ${p.key}, replaced on each certificate`}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

export default function CertificateDesigner() {
  const [courses, setCourses] = useState<DesignCourse[]>([]);
  const [designFor, setDesignFor] = useState<number | null>(null);
  const [usesDefault, setUsesDefault] = useState(false);
  const [template, setTemplate] = useState<CertificateTemplateData>(DEFAULT_TEMPLATE);
  const [savedJson, setSavedJson] = useState(JSON.stringify(designOnly(DEFAULT_TEMPLATE)));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [section, setSection] = useState<Section>("wording");
  const [sampleName, setSampleName] = useState("Ananya Ramanathan");
  const [sampleCourse, setSampleCourse] = useState("Bharatanatyam Foundation");
  const [ownBackground, setOwnBackground] = useState(false);

  const dirty = JSON.stringify(designOnly(template)) !== savedJson;
  const set = <K extends keyof CertificateTemplateData>(key: K, value: CertificateTemplateData[K]) =>
    setTemplate((prev) => ({ ...prev, [key]: value }));
  const append = (key: "title" | "presentation_line" | "description_text" | "institute_tagline", token: string) =>
    setTemplate((prev) => ({ ...prev, [key]: `${(prev[key] || "").trimEnd()} ${token}`.trim() }));

  const courseTitle = useMemo(() => courses.find((c) => c.id === designFor)?.title, [courses, designFor]);

  const show = (courseId: number | null, data: CertificateTemplateData) => {
    setUsesDefault(courseId !== null && data.course !== courseId);
    const design = designOnly({ ...DEFAULT_TEMPLATE, ...data });
    setTemplate(design);
    setSavedJson(JSON.stringify(design));
  };
  const loadFailed = (e: unknown) =>
    setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not load the design." });

  const load = async (courseId: number | null) => {
    setLoading(true);
    setMessage(null);
    try {
      show(courseId, await fetchDesign(courseId));
    } catch (e) {
      loadFailed(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDesign(null)
      .then((data) => show(null, data))
      .catch(loadFailed)
      .finally(() => setLoading(false));
    fetchDesignCourses()
      .then((d) => setCourses(d.courses))
      .catch(() => setCourses([]));
  }, []);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const switchTo = (value: string) => {
    if (dirty && !confirm("You have unsaved changes. Discard them?")) return;
    const id = value ? Number(value) : null;
    setDesignFor(id);
    const title = courses.find((c) => c.id === id)?.title;
    if (title) setSampleCourse(title);
    load(id);
  };

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const saved = await saveDesign(designFor, template);
      const design = designOnly({ ...DEFAULT_TEMPLATE, ...saved });
      setTemplate(design);
      setSavedJson(JSON.stringify(design));
      setUsesDefault(false);
      if (designFor !== null) setCourses((prev) => prev.map((c) => (c.id === designFor ? { ...c, has_design: true } : c)));
      setMessage({
        ok: true,
        text: designFor === null
          ? "Saved. Every certificate now shows this design (except courses with their own design)."
          : `Saved. Certificates for ${courseTitle || "this course"} now show this design.`,
      });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not save the design." });
    } finally {
      setSaving(false);
    }
  };

  const useDefaultDesign = async () => {
    if (designFor === null) return;
    if (!confirm(`Remove the design of ${courseTitle || "this course"}? Its certificates will show the default design again.`)) return;
    try {
      await removeCourseDesign(designFor);
      setCourses((prev) => prev.map((c) => (c.id === designFor ? { ...c, has_design: false } : c)));
      await load(designFor);
      setMessage({ ok: true, text: "Removed. This course now uses the default design." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not remove the design." });
    }
  };

  const startAgain = () => {
    if (!confirm("Start again from the standard Natya design? Your changes are not saved until you press Save.")) return;
    setTemplate({ ...DEFAULT_TEMPLATE });
  };

  const accent = template.custom_gold_color || "";
  const backgroundMode = template.watermark_url
    ? template.watermark_url === DEFAULT_LOGO ? "emblem" : "own"
    : ownBackground ? "own" : "none";

  return (
    <div className="space-y-5">
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 0; }
          body * { visibility: hidden !important; }
          .certificate-print-area, .certificate-print-area * { visibility: visible !important; }
          .certificate-print-area { position: fixed !important; left: 0; top: 0; width: 1122px !important; margin: 0 !important; padding: 0 !important; border: 0 !important; }
        }
      `}</style>

      {/* Toolbar */}
      <div className="bg-zinc-900 border border-white/10 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center gap-4 justify-between">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0">
          <label className="text-xs font-semibold text-zinc-400 shrink-0" htmlFor="design-for">Design for</label>
          <select
            id="design-for"
            value={designFor ?? ""}
            onChange={(e) => switchTo(e.target.value)}
            className="bg-black/40 border border-white/10 rounded-lg px-3 py-2 text-sm text-white min-w-0 sm:w-80 focus:outline-none focus:border-[#facc15]/60"
          >
            <option value="">All courses (default design)</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}{c.has_design ? " (own design)" : ""}
              </option>
            ))}
          </select>
          {dirty && <span className="text-xs font-semibold text-amber-300">Unsaved changes</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={startAgain} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/10 text-xs font-semibold text-zinc-300 hover:border-white/30">
            <RotateCcw className="w-3.5 h-3.5" /> Start again
          </button>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/10 text-xs font-semibold text-zinc-300 hover:border-white/30">
            <Printer className="w-3.5 h-3.5" /> Print sample
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || loading || !dirty}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#facc15] text-black text-xs font-bold hover:bg-[#fde047] disabled:opacity-40"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save design
          </button>
        </div>
      </div>

      {message && (
        <div
          role="status"
          className={`rounded-xl px-4 py-3 text-sm flex items-center gap-2 ${
            message.ok ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-300" : "bg-red-500/10 border border-red-500/20 text-red-300"
          }`}
        >
          {message.ok && <Check className="w-4 h-4 shrink-0" />}
          {message.text}
        </div>
      )}

      {designFor !== null && (
        <div className="rounded-xl border border-white/10 bg-zinc-900/60 px-4 py-3 text-xs text-zinc-400 flex flex-wrap items-center justify-between gap-3">
          {usesDefault ? (
            <span>This course uses the default design. Saving here gives it a design of its own.</span>
          ) : (
            <>
              <span>This course has its own design.</span>
              <button type="button" onClick={useDefaultDesign} className="font-semibold text-zinc-300 hover:text-white">
                Use the default design instead
              </button>
            </>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[400px_minmax(0,1fr)] gap-5 items-start">
        {/* Editor */}
        <div className="bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden">
          <div className="grid grid-cols-5 border-b border-white/10" role="tablist" aria-label="Certificate settings">
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={section === id}
                onClick={() => setSection(id)}
                className={`flex flex-col items-center gap-1 py-3 text-[11px] font-semibold border-b-2 transition-colors ${
                  section === id ? "border-[#facc15] text-white" : "border-transparent text-zinc-500 hover:text-zinc-300"
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>

          <div className="p-5 space-y-5">
            {section === "wording" && (
              <>
                <Field label="Academy name">
                  <input className={input} value={template.institute_name || ""} maxLength={255} onChange={(e) => set("institute_name", e.target.value)} />
                </Field>
                <Field label="Line under the academy name" hint="Leave empty to hide it.">
                  <input className={input} value={template.institute_tagline || ""} maxLength={255} onChange={(e) => set("institute_tagline", e.target.value)} />
                </Field>
                <Field label="Certificate title">
                  <input className={input} value={template.title || ""} maxLength={255} onChange={(e) => set("title", e.target.value)} />
                </Field>
                <Field label="Line above the student's name" hint="Leave empty to hide it.">
                  <input className={input} value={template.presentation_line || ""} maxLength={255} onChange={(e) => set("presentation_line", e.target.value)} />
                </Field>
                <div className="space-y-2">
                  <Field
                    label="Text after the student's name"
                    hint="The course name is shown below this text, unless you insert it here yourself."
                  >
                    <textarea
                      className={`${input} min-h-[72px] resize-y`}
                      value={template.description_text || ""}
                      maxLength={600}
                      onChange={(e) => set("description_text", e.target.value)}
                    />
                  </Field>
                  <Placeholders onInsert={(k) => append("description_text", k)} />
                </div>
                <p className="text-[11px] text-zinc-500 border-t border-white/5 pt-4">
                  The student&apos;s name, course name, date and certificate number are filled in automatically for each student.
                </p>
              </>
            )}

            {section === "look" && (
              <>
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-zinc-300">Colours</span>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(THEMES).map(([id, th]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => set("theme", id)}
                        aria-pressed={template.theme === id}
                        className={`flex items-center gap-2.5 rounded-lg border p-2.5 text-left text-xs font-semibold ${
                          template.theme === id ? "border-[#facc15] text-white" : "border-white/10 text-zinc-300 hover:border-white/30"
                        }`}
                      >
                        <span className="flex h-7 w-10 shrink-0 overflow-hidden rounded border border-white/20">
                          <span className="flex-1" style={{ background: th.paper }} />
                          <span className="w-2.5" style={{ background: th.heading }} />
                          <span className="w-2.5" style={{ background: th.accent }} />
                        </span>
                        {th.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-zinc-300">Accent colour</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {ACCENTS.map((c) => (
                      <button
                        key={c || "theme"}
                        type="button"
                        onClick={() => set("custom_gold_color", c)}
                        aria-label={c ? `Accent ${c}` : "Colour of the chosen theme"}
                        title={c || "Colour of the chosen theme"}
                        className={`h-7 w-7 rounded-full border-2 ${accent === c ? "border-white" : "border-white/10"}`}
                        style={{
                          background: c || `linear-gradient(135deg, ${(THEMES[template.theme || ""] || THEMES.temple_gold).accent} 50%, #3f3f46 50%)`,
                        }}
                      />
                    ))}
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 ml-1">
                      Other
                      <input
                        type="color"
                        value={accent || (THEMES[template.theme || ""] || THEMES.temple_gold).accent}
                        onChange={(e) => set("custom_gold_color", e.target.value.toUpperCase())}
                        className="h-7 w-9 cursor-pointer rounded border border-white/10 bg-transparent"
                      />
                    </label>
                  </div>
                </div>
                <Field label="Border">
                  <Choice
                    ariaLabel="Border"
                    value={template.border_style || "ornate_gold"}
                    options={Object.entries(BORDERS).map(([id, label]) => ({ id, label }))}
                    onChange={(v) => set("border_style", v)}
                  />
                </Field>
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-zinc-300">Student name style</span>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(NAME_FONTS).map(([id, f]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => set("name_font_style", id)}
                        aria-pressed={template.name_font_style === id}
                        className={`rounded-lg border px-3 py-2 text-left ${
                          template.name_font_style === id ? "border-[#facc15]" : "border-white/10 hover:border-white/30"
                        }`}
                      >
                        <span className="block text-lg text-white leading-tight truncate" style={{ fontFamily: f.family }}>
                          {sampleName.split(" ")[0] || "Ananya"}
                        </span>
                        <span className="block text-[10px] text-zinc-500">{f.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <Field label="Title size">
                  <Choice
                    ariaLabel="Title size"
                    value={template.title_font_size || "md"}
                    options={[{ id: "sm", label: "Small" }, { id: "md", label: "Medium" }, { id: "lg", label: "Large" }, { id: "xl", label: "Extra large" }]}
                    onChange={(v) => set("title_font_size", v)}
                  />
                </Field>
              </>
            )}

            {section === "logos" && (
              <>
                <PictureField
                  label="Academy logo"
                  hint="Shown at the top. Without an upload the Natya emblem is used."
                  value={template.logo_url}
                  onChange={(v) => set("logo_url", v)}
                  maxW={800}
                  maxH={800}
                  emptyText="Natya emblem"
                  checker
                />
                <Field label="Logo size">
                  <Choice
                    ariaLabel="Logo size"
                    value={template.logo_size || "md"}
                    options={[{ id: "sm", label: "Small" }, { id: "md", label: "Medium" }, { id: "lg", label: "Large" }, { id: "xl", label: "Extra large" }]}
                    onChange={(v) => set("logo_size", v)}
                  />
                </Field>
                <div className="border-t border-white/5 pt-5 space-y-5">
                  <PictureField
                    label="Partner or accreditation logo"
                    hint="Optional. Shown in the top right corner."
                    value={template.secondary_logo_url}
                    onChange={(v) => set("secondary_logo_url", v)}
                    maxW={600}
                    maxH={400}
                    emptyText="None"
                    checker
                  />
                  {template.secondary_logo_url && (
                    <Field label="Partner logo size">
                      <Choice
                        ariaLabel="Partner logo size"
                        value={template.secondary_logo_size || "sm"}
                        options={[{ id: "sm", label: "Small" }, { id: "md", label: "Medium" }, { id: "lg", label: "Large" }]}
                        onChange={(v) => set("secondary_logo_size", v)}
                      />
                    </Field>
                  )}
                </div>
                <div className="border-t border-white/5 pt-5 space-y-3">
                  <span className="text-xs font-semibold text-zinc-300">Faint picture behind the text</span>
                  <Choice
                    ariaLabel="Background picture"
                    value={backgroundMode}
                    options={[{ id: "none", label: "None" }, { id: "emblem", label: "Natya emblem" }, { id: "own", label: "My picture" }]}
                    onChange={(v) => {
                      setOwnBackground(v === "own");
                      if (v === "none") set("watermark_url", "");
                      if (v === "emblem") set("watermark_url", DEFAULT_LOGO);
                      if (v === "own" && template.watermark_url === DEFAULT_LOGO) set("watermark_url", "");
                    }}
                  />
                  {backgroundMode === "own" && (
                    <PictureField
                      label="Background picture"
                      value={template.watermark_url}
                      onChange={(v) => set("watermark_url", v)}
                      maxW={900}
                      maxH={900}
                      emptyText="None"
                    />
                  )}
                  {template.watermark_url && (
                    <Field label="Strength">
                      <input
                        type="range"
                        min={0.02}
                        max={0.2}
                        step={0.01}
                        value={template.watermark_opacity ?? 0.06}
                        onChange={(e) => set("watermark_opacity", Number(e.target.value))}
                        className="w-full accent-[#facc15]"
                        aria-label="Background picture strength"
                      />
                    </Field>
                  )}
                </div>
              </>
            )}

            {section === "signatures" && (
              <>
                {([1, 2] as const).map((n) => {
                  const name = `signatory${n}_name` as const;
                  const title = `signatory${n}_title` as const;
                  const signature = `signatory${n}_signature` as const;
                  const font = `signatory${n}_font` as const;
                  return (
                    <div key={n} className={`space-y-4 ${n === 2 ? "border-t border-white/5 pt-5" : ""}`}>
                      <div className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                        {n === 1 ? "Left signature" : "Right signature"}
                      </div>
                      <Field label="Name" hint="Leave the name and picture empty to hide this signature.">
                        <input className={input} value={template[name] || ""} maxLength={255} onChange={(e) => set(name, e.target.value)} />
                      </Field>
                      <Field label="Role">
                        <input className={input} value={template[title] || ""} maxLength={255} placeholder="e.g. Artistic Director" onChange={(e) => set(title, e.target.value)} />
                      </Field>
                      <PictureField
                        label="Signature picture"
                        hint="A PNG with a transparent background looks best. Without a picture the name is written in a handwriting style."
                        value={template[signature]}
                        onChange={(v) => set(signature, v)}
                        maxW={700}
                        maxH={240}
                        emptyText="Handwriting style"
                        checker
                      />
                      {!template[signature] && (
                        <Field label="Handwriting style">
                          <Choice
                            ariaLabel={`Handwriting style ${n}`}
                            value={template[font] || SIGNATURE_FONTS[0]}
                            options={SIGNATURE_FONTS.map((f) => ({ id: f, label: f }))}
                            onChange={(v) => set(font, v)}
                          />
                        </Field>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {section === "details" && (
              <>
                <Field label="Seal">
                  <Choice
                    ariaLabel="Seal"
                    value={template.seal_type || "gold_medallion"}
                    options={[{ id: "gold_medallion", label: "Gold seal" }, { id: "custom_seal", label: "My seal picture" }, { id: "none", label: "No seal" }]}
                    onChange={(v) => set("seal_type", v)}
                  />
                </Field>
                {template.seal_type === "custom_seal" && (
                  <PictureField
                    label="Seal picture"
                    hint="A round PNG with a transparent background."
                    value={template.seal_url}
                    onChange={(v) => set("seal_url", v)}
                    maxW={500}
                    maxH={500}
                    emptyText="No picture"
                    checker
                  />
                )}
                {(template.seal_type || "gold_medallion") === "gold_medallion" && (
                  <Field label="Words around the seal" hint={`${(template.seal_text || "").length} / 44 characters`}>
                    <input className={input} value={template.seal_text || ""} maxLength={44} onChange={(e) => set("seal_text", e.target.value)} />
                  </Field>
                )}
                <div className="border-t border-white/5 pt-3 divide-y divide-white/5">
                  <Toggle label="Issue date" hint="Shown under the seal." checked={!!template.show_issue_date} onChange={(v) => set("show_issue_date", v)} />
                  <Toggle label="Certificate number" hint="Bottom left." checked={!!template.show_verification_id} onChange={(v) => set("show_verification_id", v)} />
                  <Toggle label="QR code to verify" hint="Anyone can scan it to check the certificate is genuine." checked={!!template.show_qr} onChange={(v) => set("show_qr", v)} />
                </div>
              </>
            )}
          </div>
        </div>

        {/* Preview */}
        <div className="space-y-3 xl:sticky xl:top-4">
          <div className="bg-zinc-900 border border-white/10 rounded-2xl p-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Sample student name">
              <input className={input} value={sampleName} onChange={(e) => setSampleName(e.target.value)} />
            </Field>
            <Field label="Sample course">
              <input className={input} value={sampleCourse} onChange={(e) => setSampleCourse(e.target.value)} />
            </Field>
          </div>
          <div className="relative rounded-2xl bg-zinc-800/60 border border-white/10 p-3 sm:p-5">
            {loading && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40 rounded-2xl">
                <Loader2 className="w-6 h-6 animate-spin text-zinc-300" />
              </div>
            )}
            <div className="certificate-print-area shadow-2xl" data-testid="certificate-preview">
              <CertificateRenderer
                template={template}
                learnerName={sampleName}
                courseTitle={sampleCourse}
                verificationId="CERT-SAMPLE0000"
              />
            </div>
          </div>
          <p className="text-[11px] text-zinc-500 px-1">
            Preview with sample details. Saving changes how certificates look; it does not issue or send any certificate.
          </p>
        </div>
      </div>
    </div>
  );
}
