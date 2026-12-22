"use client";

import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";

/**
 * The certificate, drawn on a fixed A4-landscape canvas (1122 x 793 px = 297 x 210 mm
 * at 96 dpi) and scaled to fit its container. The admin preview, the student's page
 * and the printed PDF are therefore laid out identically; nothing reflows or gets cut
 * off on small screens. Every word, picture and colour comes from the template.
 */

export const CERT_W = 1122;
export const CERT_H = 793;
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://academy.natyaarts.com").replace(/\/$/, "");
export const DEFAULT_LOGO = "/img/certificate-emblem.png";

export interface CertificateTemplateData {
  id?: number | null;
  course?: number | null;
  course_title?: string | null;
  title?: string;
  institute_name?: string;
  institute_tagline?: string;
  presentation_line?: string;
  description_text?: string;
  theme?: string;
  border_style?: string;
  logo_url?: string;
  logo_size?: string;
  secondary_logo_url?: string;
  secondary_logo_size?: string;
  watermark_url?: string;
  watermark_opacity?: number;
  signatory1_name?: string;
  signatory1_title?: string;
  signatory1_signature?: string;
  signatory1_font?: string;
  signatory2_name?: string;
  signatory2_title?: string;
  signatory2_signature?: string;
  signatory2_font?: string;
  seal_type?: string;
  seal_url?: string;
  seal_text?: string;
  name_font_style?: string;
  title_font_size?: string;
  custom_gold_color?: string;
  show_qr?: boolean;
  show_verification_id?: boolean;
  show_issue_date?: boolean;
}

/** The design used until an admin saves one. No invented names: signatures appear once filled in. */
export const DEFAULT_TEMPLATE: CertificateTemplateData = {
  title: "Certificate of Completion",
  institute_name: "Natya Arts Academy",
  institute_tagline: "Classical Indian Arts",
  presentation_line: "This certificate is proudly presented to",
  description_text: "for successfully completing the course",
  theme: "temple_gold",
  border_style: "ornate_gold",
  logo_url: "",
  logo_size: "md",
  secondary_logo_url: "",
  secondary_logo_size: "sm",
  watermark_url: "",
  watermark_opacity: 0.06,
  signatory1_name: "",
  signatory1_title: "",
  signatory1_signature: "",
  signatory1_font: "Great Vibes",
  signatory2_name: "",
  signatory2_title: "",
  signatory2_signature: "",
  signatory2_font: "Alex Brush",
  seal_type: "gold_medallion",
  seal_url: "",
  seal_text: "NATYA ARTS ACADEMY • CERTIFIED",
  name_font_style: "great_vibes",
  title_font_size: "md",
  custom_gold_color: "",
  show_qr: true,
  show_verification_id: true,
  show_issue_date: true,
};

export interface CertificateTheme {
  label: string;
  paper: string;
  paperEdge: string;
  ink: string;
  muted: string;
  heading: string;
  frame: string;
  accent: string;
  dark: boolean;
}

export const THEMES: Record<string, CertificateTheme> = {
  temple_gold: {
    label: "Ivory and gold", paper: "#FCFAF3", paperEdge: "#F3ECDA", ink: "#2A2118", muted: "#6F6354",
    heading: "#6B4E14", frame: "#A4802F", accent: "#A4802F", dark: false,
  },
  royal_maroon: {
    label: "Maroon and gold", paper: "#FCF9F4", paperEdge: "#F2E8DC", ink: "#341217", muted: "#6E5B57",
    heading: "#7A1F2B", frame: "#7A1F2B", accent: "#B08A3E", dark: false,
  },
  silk_ivory: {
    label: "Navy and gold", paper: "#FAFAF7", paperEdge: "#ECEDE6", ink: "#16213A", muted: "#586074",
    heading: "#16213A", frame: "#16213A", accent: "#B08A3E", dark: false,
  },
  obsidian_gold: {
    label: "Black and gold", paper: "#161513", paperEdge: "#0B0B0A", ink: "#F3EBDD", muted: "#B3A894",
    heading: "#E2C376", frame: "#C9A44F", accent: "#C9A44F", dark: true,
  },
};

export const BORDERS: Record<string, string> = {
  ornate_gold: "Classic frame",
  double_temple: "Temple band",
  modern_clean: "Single line",
};

export const NAME_FONTS: Record<string, { label: string; family: string; script: boolean }> = {
  great_vibes: { label: "Great Vibes", family: "'Great Vibes', cursive", script: true },
  pinyon_script: { label: "Pinyon Script", family: "'Pinyon Script', cursive", script: true },
  alex_brush: { label: "Alex Brush", family: "'Alex Brush', cursive", script: true },
  cormorant: { label: "Cormorant", family: "'Cormorant Garamond', serif", script: false },
  cinzel: { label: "Cinzel", family: "'Cinzel', serif", script: false },
  playfair: { label: "Playfair Display", family: "'Playfair Display', serif", script: false },
};

export const SIGNATURE_FONTS = ["Great Vibes", "Alex Brush", "Pinyon Script"];

export const PLACEHOLDERS = [
  { key: "{student_name}", label: "Student name" },
  { key: "{course_name}", label: "Course name" },
  { key: "{issue_date}", label: "Issue date" },
  { key: "{certificate_id}", label: "Certificate number" },
];

const FONT_CSS =
  "@import url('https://fonts.googleapis.com/css2?family=Alex+Brush&family=Cinzel:wght@500;600;700&family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500&family=Great+Vibes&family=Pinyon+Script&family=Playfair+Display:wght@500;600;700&display=swap');";

const SERIF = "'Cormorant Garamond', 'Times New Roman', serif";
const CAPS = "'Cinzel', 'Times New Roman', serif";

export function formatIssueDate(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return iso || "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

export function fillPlaceholders(
  text: string | undefined,
  values: { student: string; course: string; date: string; id: string },
): string {
  return (text || "")
    .replaceAll("{student_name}", values.student)
    .replaceAll("{course_name}", values.course)
    .replaceAll("{issue_date}", values.date)
    .replaceAll("{certificate_id}", values.id);
}

/** Font size that keeps `text` on the canvas: full size up to `fits` characters, then smaller. */
export function fitSize(text: string, base: number, fits: number, min: number): number {
  const len = Array.from(text || "").length;
  return len <= fits ? base : Math.max(min, Math.round((base * fits) / len));
}

/** `hex` mixed toward black (amount < 0) or white (amount > 0). */
export function shade(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const mix = (c: number) => Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount);
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export function resolveTheme(template: CertificateTemplateData): CertificateTheme {
  const base = THEMES[template.theme || ""] || THEMES.temple_gold;
  const custom = (template.custom_gold_color || "").trim();
  return /^#[0-9a-f]{6}$/i.test(custom) ? { ...base, accent: custom } : base;
}

const LOGO_HEIGHT: Record<string, number> = { sm: 56, md: 72, lg: 92, xl: 112 };
const PARTNER_HEIGHT: Record<string, number> = { sm: 44, md: 56, lg: 68 };
const TITLE_SIZE: Record<string, number> = { sm: 34, md: 42, lg: 48, xl: 56 };
// Room for the upper block: from its top (62 px) down to just above the seal and signatures.
const UPPER_HEIGHT = 470;

function QrCode({ value, size, color }: { value: string; size: number; color: string }) {
  const path = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    }
    return { d, count };
  }, [value]);
  return (
    <svg width={size} height={size} viewBox={`-1 -1 ${path.count + 2} ${path.count + 2}`} shapeRendering="crispEdges" aria-label="Verification QR code" data-testid="cert-qr">
      <rect x="-1" y="-1" width={path.count + 2} height={path.count + 2} fill="#ffffff" />
      <path d={path.d} fill={color} />
    </svg>
  );
}

function Corner({ color, rotate }: { color: string; rotate: number }) {
  // A restrained line flourish for each corner of the classic frame.
  return (
    <svg width="74" height="74" viewBox="0 0 74 74" style={{ transform: `rotate(${rotate}deg)` }} fill="none" stroke={color}>
      <path d="M2 40 V2 H40" strokeWidth="1.6" />
      <path d="M9 30 V9 H30" strokeWidth="0.9" />
      <path d="M9 9 C22 12 30 20 33 33 C20 30 12 22 9 9 Z" strokeWidth="0.9" />
      <circle cx="40" cy="2" r="2.2" fill={color} stroke="none" />
      <circle cx="2" cy="40" r="2.2" fill={color} stroke="none" />
      <path d="M33 33 L38 38" strokeWidth="0.9" />
    </svg>
  );
}

function Frame({ style, theme }: { style: string; theme: CertificateTheme }) {
  const { frame, accent } = theme;
  if (style === "modern_clean") {
    return <div className="absolute" style={{ inset: 30, border: `1.5px solid ${frame}` }} />;
  }
  if (style === "double_temple") {
    return (
      <>
        <svg className="absolute" style={{ inset: 22 }} width={CERT_W - 44} height={CERT_H - 44}>
          <defs>
            <pattern id="cert-temple-band" width="18" height="18" patternUnits="userSpaceOnUse">
              <path d="M9 2 L16 9 L9 16 L2 9 Z" fill="none" stroke={accent} strokeWidth="1" />
              <circle cx="9" cy="9" r="1.6" fill={accent} />
            </pattern>
            <mask id="cert-temple-mask">
              <rect width="100%" height="100%" fill="white" />
              <rect x="18" y="18" width={CERT_W - 44 - 36} height={CERT_H - 44 - 36} fill="black" />
            </mask>
          </defs>
          <rect width="100%" height="100%" fill="url(#cert-temple-band)" mask="url(#cert-temple-mask)" opacity="0.55" />
        </svg>
        <div className="absolute" style={{ inset: 22, border: `1.5px solid ${frame}` }} />
        <div className="absolute" style={{ inset: 40, border: `1.5px solid ${frame}` }} />
        <div className="absolute" style={{ inset: 46, border: `0.75px solid ${accent}` }} />
      </>
    );
  }
  return (
    <>
      <div className="absolute" style={{ inset: 24, border: `2px solid ${frame}` }} />
      <div className="absolute" style={{ inset: 32, border: `0.75px solid ${accent}` }} />
      <div className="absolute" style={{ top: 38, left: 38 }}><Corner color={accent} rotate={0} /></div>
      <div className="absolute" style={{ top: 38, right: 38 }}><Corner color={accent} rotate={90} /></div>
      <div className="absolute" style={{ bottom: 38, right: 38 }}><Corner color={accent} rotate={180} /></div>
      <div className="absolute" style={{ bottom: 38, left: 38 }}><Corner color={accent} rotate={270} /></div>
    </>
  );
}

function Seal({ text, theme }: { text: string; theme: CertificateTheme }) {
  const gold = theme.accent;
  const light = shade(gold, 0.45);
  const deep = shade(gold, -0.35);
  const ink = shade(gold, -0.62);
  const points = 40;
  let rosette = "";
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? 58 : 53.5;
    const a = (Math.PI * i) / points;
    rosette += `${i ? "L" : "M"}${(60 + r * Math.sin(a)).toFixed(2)} ${(60 - r * Math.cos(a)).toFixed(2)}`;
  }
  const label = (text || "").trim().toUpperCase();
  const ring = label ? `${label} • ` : "";
  return (
    <svg width="104" height="104" viewBox="0 0 120 120" data-testid="cert-seal">
      <defs>
        <radialGradient id="cert-seal-gold" cx="40%" cy="35%" r="75%">
          <stop offset="0%" stopColor={light} />
          <stop offset="55%" stopColor={gold} />
          <stop offset="100%" stopColor={deep} />
        </radialGradient>
        <path id="cert-seal-ring" d="M60 21 a39 39 0 1 1 0 78 a39 39 0 1 1 0 -78" />
      </defs>
      <path d={`${rosette}Z`} fill="url(#cert-seal-gold)" />
      <circle cx="60" cy="60" r="49" fill="none" stroke={ink} strokeOpacity="0.55" strokeWidth="0.9" />
      <circle cx="60" cy="60" r="30" fill="none" stroke={ink} strokeOpacity="0.55" strokeWidth="0.9" />
      {label && (
        <text fill={ink} fillOpacity="0.85" fontSize={ring.length > 40 ? 6 : 7.2} fontFamily={CAPS} fontWeight={600}>
          {/* Spread evenly over the whole ring (2 x pi x 39 = 245). */}
          <textPath href="#cert-seal-ring" textLength="242" lengthAdjust="spacing">{ring}</textPath>
        </text>
      )}
      {/* Eight-petal lotus at the centre. */}
      <g transform="translate(60 60)" fill="none" stroke={ink} strokeOpacity="0.7" strokeWidth="1">
        {Array.from({ length: 8 }).map((_, i) => (
          <path key={i} d="M0 -3 C5 -9 5 -16 0 -22 C-5 -16 -5 -9 0 -3 Z" transform={`rotate(${i * 45})`} />
        ))}
        <circle r="3" fill={ink} fillOpacity="0.7" stroke="none" />
      </g>
    </svg>
  );
}

function Signatory({
  name, title, signature, font, theme,
}: { name?: string; title?: string; signature?: string; font?: string; theme: CertificateTheme }) {
  if (!name && !signature && !title) return <div style={{ width: 250 }} />;
  return (
    <div className="flex flex-col items-center" style={{ width: 250 }} data-testid="cert-signatory">
      <div className="flex items-end justify-center" style={{ height: 58 }}>
        {signature ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={signature} alt="" style={{ maxHeight: 56, maxWidth: 210, objectFit: "contain" }} />
        ) : name ? (
          <span style={{ fontFamily: `'${font || "Great Vibes"}', cursive`, fontSize: 32, color: theme.ink, lineHeight: 1 }}>
            {name}
          </span>
        ) : null}
      </div>
      <div style={{ width: 210, height: 1, background: theme.muted, opacity: 0.6, margin: "6px 0 7px" }} />
      {name && (
        <div style={{ fontFamily: SERIF, fontSize: 16, fontWeight: 600, color: theme.ink, lineHeight: 1.2 }}>{name}</div>
      )}
      {title && (
        <div style={{ fontFamily: CAPS, fontSize: 9.5, letterSpacing: "0.16em", color: theme.muted, marginTop: 3, textTransform: "uppercase" }}>
          {title}
        </div>
      )}
    </div>
  );
}

interface CertificateRendererProps {
  template: CertificateTemplateData;
  learnerName: string;
  courseTitle: string;
  issuedAt?: string;
  verificationId?: string;
  /** Kept for callers of the old renderer; layout is the same everywhere now. */
  isPrintMode?: boolean;
}

/** The certificate canvas itself, at its natural 1122 x 793 size. */
export function CertificateCanvas({
  template,
  learnerName,
  courseTitle,
  issuedAt,
  verificationId = "CERT-SAMPLE",
}: CertificateRendererProps) {
  const t = { ...DEFAULT_TEMPLATE, ...template };
  const theme = resolveTheme(t);
  const student = learnerName || "Student Name";
  const course = courseTitle || "Course Name";
  const date = formatIssueDate(issuedAt);
  const values = { student, course, date, id: verificationId };
  const fill = (s?: string) => fillPlaceholders(s, values);

  const nameFont = NAME_FONTS[t.name_font_style || ""] || NAME_FONTS.great_vibes;
  const nameSize = nameFont.script ? fitSize(student, 70, 20, 40) : fitSize(student, 50, 24, 30);
  const title = fill(t.title);
  // Cinzel capitals with 0.12em spacing take about 0.86 x font size per character; 880 px wide at most.
  const titleSize = Math.max(22, Math.min(TITLE_SIZE[t.title_font_size || "md"] || 42, Math.floor(880 / (Math.max(1, Array.from(title).length) * 0.86))));
  const description = fill(t.description_text);
  // Wording that already names the course does not repeat it on its own line.
  const showCourseLine = !(t.description_text || "").includes("{course_name}");
  const courseSize = fitSize(course, 30, 44, 20);
  const logo = t.logo_url || DEFAULT_LOGO;
  const logoHeight = LOGO_HEIGHT[t.logo_size || "md"] || 72;
  const showSeal = t.seal_type !== "none" && (t.seal_type !== "custom_seal" || !!t.seal_url);
  const verifyUrl = `${SITE_URL}/verify/${verificationId}`;

  const upper = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  useLayoutEffect(() => {
    const measure = () => {
      const el = upper.current;
      if (!el || !el.scrollHeight) return;
      const next = Math.min(1, UPPER_HEIGHT / el.scrollHeight);
      setFit((prev) => (Math.abs(next - prev) > 0.005 ? next : prev));
    };
    measure();
    // Web fonts change the height once they arrive.
    let live = true;
    document.fonts?.ready.then(() => live && measure());
    return () => {
      live = false;
    };
  });

  return (
    <div
      className="certificate-canvas relative overflow-hidden select-none"
      data-testid="certificate-canvas"
      style={{
        width: CERT_W,
        height: CERT_H,
        color: theme.ink,
        background: `radial-gradient(ellipse at center, ${theme.paper} 55%, ${theme.paperEdge} 100%)`,
        WebkitPrintColorAdjust: "exact",
        printColorAdjust: "exact",
      }}
    >
      <style>{FONT_CSS}</style>

      {t.watermark_url && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={t.watermark_url} alt="" style={{ width: 400, height: 400, objectFit: "contain", opacity: t.watermark_opacity ?? 0.06 }} />
        </div>
      )}

      <Frame style={t.border_style || "ornate_gold"} theme={theme} />

      {t.secondary_logo_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={t.secondary_logo_url}
          alt=""
          className="absolute"
          style={{ top: 70, right: 96, height: PARTNER_HEIGHT[t.secondary_logo_size || "sm"] || 44, maxWidth: 150, objectFit: "contain" }}
        />
      )}

      {/* Header, title, name, course: shrunk to fit above the seal if a design makes it too tall. */}
      <div
        ref={upper}
        className="absolute flex flex-col items-center text-center"
        style={{ top: 62, left: 110, right: 110, transform: fit < 1 ? `scale(${fit})` : undefined, transformOrigin: "top center" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo} alt="" style={{ height: logoHeight, maxWidth: 260, objectFit: "contain" }} data-testid="cert-logo" />
        {t.institute_name && (
          <div style={{ fontFamily: CAPS, fontSize: 21, fontWeight: 600, letterSpacing: "0.3em", color: theme.heading, marginTop: 12, textTransform: "uppercase" }}>
            {fill(t.institute_name)}
          </div>
        )}
        {t.institute_tagline && (
          <div style={{ fontFamily: CAPS, fontSize: 10.5, letterSpacing: "0.26em", color: theme.muted, marginTop: 5, textTransform: "uppercase" }}>
            {fill(t.institute_tagline)}
          </div>
        )}
        <div className="flex items-center justify-center" style={{ gap: 10, marginTop: 14 }}>
          <div style={{ width: 120, height: 1, background: theme.accent, opacity: 0.7 }} />
          <div style={{ width: 7, height: 7, transform: "rotate(45deg)", background: theme.accent }} />
          <div style={{ width: 120, height: 1, background: theme.accent, opacity: 0.7 }} />
        </div>

        <h1
          style={{ fontFamily: CAPS, fontSize: titleSize, fontWeight: 600, letterSpacing: "0.12em", color: theme.heading, margin: "18px 0 0", lineHeight: 1.1, textTransform: "uppercase", whiteSpace: "nowrap" }}
          data-testid="cert-title"
        >
          {title}
        </h1>
        {t.presentation_line && (
          <div style={{ fontFamily: SERIF, fontStyle: "italic", fontSize: 19, color: theme.muted, marginTop: 14 }}>
            {fill(t.presentation_line)}
          </div>
        )}

        <div
          style={{ fontFamily: nameFont.family, fontSize: nameSize, color: theme.ink, lineHeight: 1.15, marginTop: nameFont.script ? 6 : 12, whiteSpace: "nowrap" }}
          data-testid="cert-name"
        >
          {student}
        </div>
        <div style={{ width: 520, height: 1, background: theme.accent, opacity: 0.75, marginTop: nameFont.script ? 2 : 8 }} />

        {description && (
          <div style={{ fontFamily: SERIF, fontSize: 18, color: theme.muted, marginTop: 14, maxWidth: 760, lineHeight: 1.45 }} data-testid="cert-description">
            {description}
          </div>
        )}
        {showCourseLine && (
          <div
            style={{ fontFamily: SERIF, fontSize: courseSize, fontWeight: 700, color: theme.heading, marginTop: 6, maxWidth: 820, lineHeight: 1.2 }}
            data-testid="cert-course"
          >
            {course}
          </div>
        )}
      </div>

      {/* Signatures and seal */}
      <div className="absolute flex items-end justify-between" style={{ left: 120, right: 120, bottom: 118 }}>
        <Signatory name={t.signatory1_name} title={t.signatory1_title} signature={t.signatory1_signature} font={t.signatory1_font} theme={theme} />
        <div className="flex flex-col items-center" style={{ width: 180 }}>
          {showSeal &&
            (t.seal_type === "custom_seal" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={t.seal_url} alt="" style={{ width: 104, height: 104, objectFit: "contain" }} data-testid="cert-seal" />
            ) : (
              <Seal text={fill(t.seal_text)} theme={theme} />
            ))}
          {t.show_issue_date && (
            <div style={{ fontFamily: SERIF, fontSize: 14, color: theme.muted, marginTop: showSeal ? 6 : 0 }} data-testid="cert-date">
              Issued on {date}
            </div>
          )}
        </div>
        <Signatory name={t.signatory2_name} title={t.signatory2_title} signature={t.signatory2_signature} font={t.signatory2_font} theme={theme} />
      </div>

      {/* Footer: certificate number and verification */}
      <div className="absolute flex items-end justify-between" style={{ left: 124, right: 124, bottom: 50 }}>
        <div style={{ fontFamily: CAPS, fontSize: 9.5, letterSpacing: "0.14em", color: theme.muted }}>
          {t.show_verification_id && (
            <span data-testid="cert-id">
              CERTIFICATE NO. <span style={{ color: theme.ink, fontWeight: 600 }}>{verificationId}</span>
            </span>
          )}
        </div>
        {t.show_qr && (
          <div className="flex items-end" style={{ gap: 10 }}>
            <div className="text-right" style={{ fontFamily: SERIF, fontSize: 12, color: theme.muted, lineHeight: 1.3 }}>
              <div>Scan to verify</div>
              <div style={{ color: theme.ink }}>{verifyUrl.replace(/^https?:\/\//, "")}</div>
            </div>
            <QrCode value={verifyUrl} size={58} color="#111111" />
          </div>
        )}
      </div>
    </div>
  );
}

/** The certificate scaled to the width of its container; prints at full A4 size. */
export default function CertificateRenderer(props: CertificateRendererProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / CERT_W);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={viewport} className="certificate-viewport relative w-full" style={{ aspectRatio: `${CERT_W} / ${CERT_H}` }}>
      <style>{`
        @media print {
          .certificate-viewport { width: ${CERT_W}px !important; height: ${CERT_H}px !important; aspect-ratio: auto !important; }
          .certificate-viewport > .certificate-scale { transform: none !important; visibility: visible !important; }
        }
      `}</style>
      <div
        className="certificate-scale absolute left-0 top-0 origin-top-left"
        style={{ transform: `scale(${scale || 1})`, visibility: scale ? "visible" : "hidden" }}
      >
        <CertificateCanvas {...props} />
      </div>
    </div>
  );
}
