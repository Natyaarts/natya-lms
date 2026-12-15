import { Suspense } from "react";
import type { Metadata } from "next";
import MomentsFeed from "@/components/moments/MomentsFeed";

export const metadata: Metadata = {
  title: "Natya Moments | Natya Arts",
  description: "Short videos from Natya Arts classes and performances.",
};

export default function MomentsPage() {
  return (
    <Suspense fallback={<main className="fixed inset-x-0 bottom-0 top-20 bg-black" />}>
      <MomentsFeed />
    </Suspense>
  );
}
