"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { MessageSquare } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import RequireSignIn from "@/components/auth/RequireSignIn";
import PausedCoursesNotice from "@/components/PausedCoursesNotice";
import { hasCourseWork, isLiveCourse } from "@/lib/myCourse";

export default function Dashboard() {
  return (
    <RequireSignIn>
      <MyLearning />
    </RequireSignIn>
  );
}

function MyLearning() {
  const { user, loading: authLoading } = useAuth();
  const [loading, setLoading] = useState(true);
  const [courses, setCourses] = useState<any[]>([]);
  const [announcements, setAnnouncements] = useState<any[]>([]);

  useEffect(() => {
    // Signed in (RequireSignIn) but not onboarded yet: finish onboarding first.
    if (!authLoading && user) {
      if (user.is_onboarded === false && !user.is_superuser && !user.is_teacher) {
        window.location.href = "/onboarding";
        return;
      }
    }
  }, [user, authLoading]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/my_courses/`, {
          credentials: "include"
        });
        if (res.ok) setCourses(await res.json());

        const annRes = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/announcements/`, {
          credentials: "include"
        });
        if (annRes.ok) setAnnouncements(await annRes.json());
      } catch (err) {
        console.error("Error fetching data:", err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  return (
    <div className="min-h-screen bg-black text-white font-sans pb-24">
      {/* Main Content */}
      <div className="pt-20">
        {/* Banner Section */}
        <div className="relative h-64 md:h-80 w-full">
          <Image 
            src="/img/banner.jpg" 
            alt="Dashboard Banner" 
            fill 
            className="object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/50 to-transparent" />
          
          <div className="absolute bottom-0 left-0 w-full p-6">
            <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div>
                <h1 className="text-4xl md:text-5xl font-bold mb-2">My Learning</h1>
                <p className="text-zinc-300 text-lg">Pick up right where you left off.</p>
              </div>
              <Link
                href="/chat"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white/10 hover:bg-[#facc15] hover:text-black border border-white/15 text-white font-semibold text-sm transition-all backdrop-blur-md shrink-0 w-fit group"
              >
                <MessageSquare className="w-4 h-4 text-[#facc15] group-hover:text-black transition-colors" />
                <span>Messages & Chat</span>
              </Link>
            </div>
          </div>
        </div>

        <div className="px-6 max-w-7xl mx-auto mt-12">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-12">
            {/* Left 2 Cols: My Courses */}
            <div className="lg:col-span-2">
              <h2 className="text-2xl font-bold mb-6 text-white flex items-center gap-2">
                My Courses
                {!loading && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-white/5">{courses.length}</span>
                )}
              </h2>

              {/* Courses an admin has paused for this student: shown with a message, not hidden. */}
              <PausedCoursesNotice className="mb-6" />

              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {[1, 2].map((i) => (
                    <div key={i} className="h-[300px] bg-zinc-900 animate-pulse rounded-3xl"></div>
                  ))}
                </div>
              ) : courses.length === 0 ? (
                <div className="text-center py-20 bg-[#0a0a0a] border border-white/10 rounded-3xl">
                  <h3 className="text-2xl font-bold mb-4">No courses yet</h3>
                  <p className="text-zinc-400 mb-8 max-w-md mx-auto">You haven't enrolled in any masterclasses yet. Explore our catalog and begin your musical journey today.</p>
                  <Link href="/courses" className="inline-flex items-center justify-center px-8 py-3 bg-[#facc15] text-black font-semibold rounded-full hover:bg-yellow-400 transition-colors">
                    Browse Catalog
                  </Link>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {courses.map((course) => (
                    <Link key={course.id} href={`/my-courses/${course.id}`}>
                      <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="bg-[#0a0a0a] border border-white/10 rounded-3xl overflow-hidden hover:border-[#facc15]/50 transition-colors group h-full flex flex-col"
                      >
                        <div className="h-48 bg-zinc-800 relative overflow-hidden shrink-0">
                          <img
                            src={course.thumbnail || "https://images.unsplash.com/photo-1514320291840-2e0a9bf2a9ae?q=80&w=1470&auto=format&fit=crop"}
                            alt={course.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                          />
                          <div className="absolute inset-0 bg-black/40 group-hover:bg-transparent transition-colors" />
                          {/* Phase 4.5 CORRECTION: the dashboard's normal
                              progress display now uses course.completion_percentage
                              (module/assessment-aware, backend-authoritative --
                              CourseSerializer.to_representation via
                              courses/services/completion.py), not the legacy
                              lesson-only course.progress_percentage (Phase 3.9).
                              The legacy field is untouched and still served by
                              the API for any other consumer -- this page simply
                              no longer reads it, so there is exactly one
                              progress definition on screen. null (locked/no
                              access, or anonymous) renders no badge/bar fill
                              at all rather than a misleading number --
                              no fallback progress is invented client-side. */}
                          {/* The card opens the student's course page
                              (/my-courses/<id>). Progress and "Certificate
                              Ready" only mean something for a course with
                              lessons or tests: one without (most live
                              courses) is reported as 100% complete, so it
                              shows "Live course" instead. */}
                          {!hasCourseWork(course) ? (
                            isLiveCourse(course) && (
                              <div className="absolute bottom-4 left-4 bg-black/60 backdrop-blur px-3 py-1 rounded-full text-xs font-medium border border-white/10">
                                Live course
                              </div>
                            )
                          ) : course.is_completed ? (
                            <div className="absolute bottom-4 left-4 bg-green-500/80 backdrop-blur px-3 py-1 rounded-full text-xs font-semibold border border-white/10 text-black">
                              🎓 Certificate Ready
                            </div>
                          ) : typeof course.completion_percentage === "number" && (
                            <div className="absolute bottom-4 left-4 bg-black/60 backdrop-blur px-3 py-1 rounded-full text-xs font-medium border border-white/10">
                              {course.completion_percentage}% Completed
                            </div>
                          )}
                        </div>
                        <div className="p-6 flex flex-col grow">
                          <h3 className="text-xl font-bold mb-2 group-hover:text-[#facc15] transition-colors">{course.title}</h3>
                          <p className="text-zinc-400 text-sm mb-6 line-clamp-2 grow">{course.description}</p>
                          {hasCourseWork(course) && (
                            <div className="w-full bg-zinc-900 rounded-full h-2 overflow-hidden mb-2">
                              <div
                                className="bg-[#facc15] h-full"
                                style={{ width: `${typeof course.completion_percentage === "number" ? course.completion_percentage : 0}%` }}
                              />
                            </div>
                          )}
                        </div>
                      </motion.div>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Right 1 Col: Announcements & Chat */}
            <div className="lg:col-span-1 space-y-8">
              {/* Mentor Chat Quick Access Card */}
              <div className="p-6 bg-gradient-to-br from-[#141414] to-[#0a0a0a] border border-white/10 rounded-3xl relative overflow-hidden shadow-lg">
                <div className="flex items-center gap-3 mb-3">
                  <div className="w-10 h-10 rounded-xl bg-[#facc15]/10 border border-[#facc15]/20 flex items-center justify-center text-[#facc15]">
                    <MessageSquare className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Mentor Chat</h3>
                    <p className="text-xs text-zinc-400">Direct 1-on-1 messaging</p>
                  </div>
                </div>
                <p className="text-xs text-zinc-300 mb-4 leading-relaxed">
                  Have questions about your lessons or practice routines? Connect directly with your instructors and mentors.
                </p>
                <Link
                  href="/chat"
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black font-bold text-xs transition-colors shadow-sm"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Open Messages</span>
                </Link>
              </div>

              <div>
                <h2 className="text-2xl font-bold mb-6 text-white flex items-center gap-2">
                  Announcements
                  {!loading && announcements.length > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-purple-950/40 text-purple-400 border border-purple-500/20">{announcements.length}</span>
                  )}
                </h2>

              {loading ? (
                <div className="space-y-4">
                  {[1, 2].map((i) => (
                    <div key={i} className="h-40 bg-zinc-900 animate-pulse rounded-3xl"></div>
                  ))}
                </div>
              ) : announcements.length === 0 ? (
                <div className="p-8 text-center text-zinc-500 border border-dashed border-white/10 rounded-3xl">
                  No announcements yet
                </div>
              ) : (
                <div className="space-y-4">
                  {announcements.map((ann) => (
                    <motion.div
                      key={ann.id}
                      initial={{ opacity: 0, x: 20 }}
                      animate={{ opacity: 1, x: 0 }}
                      className="p-6 bg-[#0a0a0a] border border-white/10 rounded-3xl space-y-3 shadow-md"
                    >
                      <div className="flex items-center justify-between">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                          ann.course
                            ? 'border border-blue-500/20 bg-blue-500/10 text-blue-400'
                            : 'border border-purple-500/20 bg-purple-500/10 text-purple-400'
                        }`}>
                          {ann.course ? 'Course Update' : 'Global Update'}
                        </span>
                        <span className="text-xs text-zinc-500 font-medium">
                          {new Date(ann.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-white leading-snug">
                        {ann.title}
                      </h3>
                      <p className="text-xs text-zinc-400 leading-relaxed whitespace-pre-wrap">
                        {ann.content}
                      </p>
                      {ann.sender_name && (
                        <div className="text-[10px] text-zinc-500 font-medium pt-2 border-t border-white/5">
                          Posted by {ann.sender_name}
                        </div>
                      )}
                    </motion.div>
                  ))}
                </div>
              )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
