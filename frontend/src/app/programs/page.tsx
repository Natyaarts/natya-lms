import type { Metadata } from "next";
import ProgramsList from "@/components/programs/ProgramsList";

export const metadata: Metadata = {
  title: "Programs | Natya Arts",
  description: "Photos and videos from Natya Arts programs and performances.",
};

export default function ProgramsPage() {
  return <ProgramsList />;
}
