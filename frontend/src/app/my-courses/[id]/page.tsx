"use client";

import { useParams } from "next/navigation";
import MyCourseView from "@/components/my-course/MyCourseView";

// A student's own course, opened from My Learning: teacher, mentor, classes and recordings.
export default function MyCoursePage() {
  const { id } = useParams<{ id: string }>();
  // key: a different course starts from a clean page.
  return <MyCourseView key={id} courseId={Number(id)} />;
}
