import type { Metadata } from "next";
import ProgramView from "@/components/programs/ProgramView";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

type Params = { params: Promise<{ slug: string }> };

/** Title, text and cover for link previews (WhatsApp, Instagram). The page itself loads in the browser. */
export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  try {
    const res = await fetch(`${API_BASE}/api/cms/programs/${encodeURIComponent(slug)}/`, { next: { revalidate: 600 } });
    if (!res.ok) return { title: "Programs | Natya Arts" };
    const p: { title: string; summary: string; cover_url: string | null } = await res.json();
    return {
      title: `${p.title} | Natya Arts`,
      description: p.summary || "Photos and videos from a Natya Arts program.",
      openGraph: {
        title: p.title,
        description: p.summary || undefined,
        images: p.cover_url ? [{ url: p.cover_url }] : undefined,
      },
    };
  } catch {
    return { title: "Programs | Natya Arts" };
  }
}

export default async function ProgramPage({ params }: Params) {
  const { slug } = await params;
  return <ProgramView slug={slug} />;
}
