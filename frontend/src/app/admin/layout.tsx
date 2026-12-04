"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import ChatUnreadPill from "@/components/chat/ChatUnreadPill";
import ThemeToggle from "@/components/theme/ThemeToggle";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [isAdmin, setIsAdmin] = useState(false);
  const [user, setUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  // Below lg the sidebar is an off-canvas drawer.
  const [navOpen, setNavOpen] = useState(false);

  const handleLogout = async () => {
    try {
      sessionStorage.removeItem("natya_admin_user");
    } catch {}
    try {
      await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/auth/logout/`, {
        method: 'POST',
        credentials: 'include'
      });
    } catch (err) {
      console.error(err);
    }
    window.location.href = '/admin/login';
  };

  useEffect(() => {
    // Skip auth check for login page
    if (pathname === '/admin/login') {
      setLoading(false);
      setIsAdmin(true);
      return;
    }

    // Fast path: hydrate immediately from sessionStorage if login just completed
    let hadCachedUser = false;
    try {
      const rawCached = sessionStorage.getItem("natya_admin_user");
      if (rawCached) {
        const cached = JSON.parse(rawCached);
        if (cached && (cached.is_superuser || cached.is_staff || cached.is_teacher || cached.is_mentor)) {
          setUser(cached);
          setIsAdmin(true);
          setLoading(false);
          hadCachedUser = true;
          if (!(cached.is_superuser || cached.is_staff) && window.location.pathname === "/admin") {
            window.location.href = "/admin/courses";
            return;
          }
        }
      }
    } catch {}

    // Verify user session in the background (or foreground if no cached user)
    fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/auth/user/`, { credentials: 'include' })
      .then(res => {
        if (res.ok) {
          return res.json();
        } else {
          throw new Error("Not authenticated");
        }
      })
      .then(data => {
        setUser(data);
        try {
          sessionStorage.setItem("natya_admin_user", JSON.stringify(data));
        } catch {}
        // is_staff ("Admin", non-superuser) previously fell through to
        // /dashboard here even though several backend permission classes
        // already trusted is_staff for admin-level access (course/lesson
        // editing, live batches) -- this closes that frontend/backend gap.
        if (data.is_superuser || data.is_staff || data.is_teacher || data.is_mentor) {
          setIsAdmin(true);
          if (!(data.is_superuser || data.is_staff) && window.location.pathname === "/admin") {
            window.location.href = "/admin/courses";
          }
        } else {
          window.location.href = "/dashboard";
        }
      })
      .catch(err => {
        console.error(err);
        try {
          sessionStorage.removeItem("natya_admin_user");
        } catch {}
        if (!hadCachedUser) {
          window.location.href = "/admin/login";
        }
      })
      .finally(() => setLoading(false));
  }, [pathname]);

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center text-white">
        <div className="w-8 h-8 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!isAdmin) return null;

  if (pathname === '/admin/login') {
    return <>{children}</>;
  }

  // Icons reused across role-specific nav sets below.
  const icons = {
    overview: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></svg>,
    users: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>,
    courses: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>,
    onboarding: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>,
    payments: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>,
    payouts: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h1"/><rect width="16" height="12" x="7" y="8" rx="2"/><path d="M13 12v4"/><path d="M11 14h4"/></svg>,
    liveClasses: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2"/></svg>,
    availability: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/></svg>,
    orders: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>,
    subscriptionPlans: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v4"/><path d="m16.24 7.76 2.83-2.83"/><path d="M18 12h4"/><path d="m16.24 16.24 2.83 2.83"/><path d="M12 18v4"/><path d="m4.93 19.07 2.83-2.83"/><path d="M2 12h4"/><path d="m4.93 4.93 2.83 2.83"/></svg>,
    refunds: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>,
    invoices: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 2h11l5 5v13a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path d="M14 2v6h6"/><path d="M9 13h6"/><path d="M9 17h6"/></svg>,
    teachersMentors: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/><path d="m16 11 2 2 4-4"/></svg>,
    assignments: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>,
    exams: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/></svg>,
    certificates: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg>,
    subscriptions: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>,
    earnings: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v20"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>,
    reconciliation: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>,
    notifications: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg>,
    chat: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>,
    auditLogs: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8v4l3 3"/><path d="M3.05 11a9 9 0 1 1 .5 4"/><path d="M3 4v7h7"/></svg>,
    billing: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 6v2"/><path d="M12 16v2"/></svg>,
    videoProtection: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>,
  };

  const exitIcon = (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-zinc-500"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>
  );

  // Role-aware navigation: Super Admin and Admin (is_staff) both get the
  // full admin surface -- Admin/Super Admin: full administrative access.
  // Teacher/Mentor get a narrower, scoped set of pages. Nav is a display
  // convenience only -- the backend (DRF permissions) is what actually
  // enforces access, not this list.
  const isFullAdmin = !!(user?.is_superuser || user?.is_staff);
  const isTeacher = !isFullAdmin && !!user?.is_teacher;
  const isMentor = !isFullAdmin && !isTeacher && !!user?.is_mentor;

  // Full Admin/Super Admin gets a sectioned nav (Custom Admin Dashboard
  // Completion phase's target structure); Teacher/Mentor keep their
  // existing narrower flat list, unchanged.
  const sections = isFullAdmin
    ? [
        {
          title: "Main",
          links: [
            { name: "Overview", href: "/admin", icon: icons.overview },
            { name: "Users", href: "/admin/users", icon: icons.users },
            { name: "Onboarding Fields", href: "/admin/onboarding-fields", icon: icons.onboarding },
            { name: "Teachers/Mentors", href: "/admin/teachers-mentors", icon: icons.teachersMentors },
            { name: "Courses", href: "/admin/courses", icon: icons.courses },
            { name: "Live Classes", href: "/admin/live-classes", icon: icons.liveClasses },
            { name: "Exams", href: "/admin/exams", icon: icons.exams },
            { name: "Assignments", href: "/admin/assignments", icon: icons.assignments },
            { name: "Certificates", href: "/admin/certificates", icon: icons.certificates },
          ],
        },
        {
          title: "Commerce",
          links: [
            { name: "Orders", href: "/admin/orders", icon: icons.orders },
            { name: "Payments", href: "/admin/payments", icon: icons.payments },
            { name: "Subscriptions", href: "/admin/subscriptions", icon: icons.subscriptions },
            { name: "Subscription Plans", href: "/admin/subscription-plans", icon: icons.subscriptionPlans },
            { name: "Student Billing", href: "/admin/billing", icon: icons.billing },
            { name: "Refunds", href: "/admin/refunds", icon: icons.refunds },
            { name: "Invoices", href: "/admin/invoices", icon: icons.invoices },
          ],
        },
        {
          title: "Finance",
          links: [
            { name: "Earnings", href: "/admin/earnings", icon: icons.earnings },
            { name: "Payouts", href: "/admin/payouts", icon: icons.payouts },
            { name: "Teacher Salary", href: "/admin/teacher-salary", icon: icons.earnings },
            { name: "Reconciliation", href: "/admin/reconciliation", icon: icons.reconciliation },
          ],
        },
        {
          title: "Communication",
          links: [
            { name: "Notifications", href: "/admin/notifications", icon: icons.notifications },
            { name: "Chat Management", href: "/admin/chat", icon: icons.chat },
          ],
        },
        {
          title: "Operations",
          links: [
            { name: "Availability", href: "/admin/availability", icon: icons.availability },
            { name: "Onboarding", href: "/admin/onboarding-fields", icon: icons.onboarding },
            { name: "Audit Logs", href: "/admin/audit-logs", icon: icons.auditLogs },
            { name: "Video Protection", href: "/admin/video-protection", icon: icons.videoProtection },
          ],
        },
      ]
    : isTeacher
    ? [
        {
          title: "Main Menu",
          links: [
            { name: "My Courses", href: "/admin/courses", icon: icons.courses },
            { name: "My Students", href: "/admin/students", icon: icons.users },
            { name: "Live Classes", href: "/admin/live-classes", icon: icons.liveClasses },
            { name: "Exams", href: "/admin/exams", icon: icons.exams },
            { name: "Chat", href: "/admin/messages", icon: icons.chat },
            { name: "Availability", href: "/admin/availability", icon: icons.availability },
            { name: "My Earnings", href: "/admin/my-earnings", icon: icons.payouts },
          ],
        },
      ]
    : isMentor
    ? [
        {
          title: "Main Menu",
          links: [
            { name: "My Students", href: "/admin/students", icon: icons.users },
            { name: "Live Classes", href: "/admin/live-classes", icon: icons.liveClasses },
            { name: "Chat", href: "/admin/messages", icon: icons.chat },
            { name: "Availability", href: "/admin/availability", icon: icons.availability },
            { name: "Assigned Courses", href: "/admin/courses", icon: icons.courses },
            { name: "My Earnings", href: "/admin/my-earnings", icon: icons.payouts },
          ],
        },
      ]
    : [];

  return (
    <div className="min-h-dvh bg-[#09090b] text-zinc-100 flex font-sans selection:bg-[#facc15]/30">
      {/* Backdrop for the mobile/tablet drawer */}
      {navOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
          onClick={() => setNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar: static from lg up, slide-in drawer below */}
      <div
        className={`fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw] transform transition-transform duration-200 lg:sticky lg:inset-y-auto lg:top-0 lg:z-auto lg:w-60 lg:translate-x-0 bg-[#09090b] border-r border-white/5 flex flex-col h-dvh ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="h-14 px-6 border-b border-white/5 flex items-center justify-between shrink-0">
          <Link href={isFullAdmin ? "/admin" : "/admin/courses"} onClick={() => setNavOpen(false)} className="flex items-center gap-2 transition-opacity hover:opacity-80">
            <img src="/img/logo.png" alt="Natya Admin" className="h-6 w-auto" />
            <span className="text-[10px] font-bold tracking-widest text-zinc-500 uppercase mt-0.5">
              {isFullAdmin ? "Admin" : isTeacher ? "Teacher" : "Mentor"}
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setNavOpen(false)}
            className="lg:hidden -mr-2 p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
            aria-label="Close menu"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
        
        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto custom-scrollbar">
          {sections.map((section) => (
            <div key={section.title}>
              <div className="text-xs font-semibold text-zinc-500 uppercase tracking-wider mb-3 px-3">{section.title}</div>
              <div className="space-y-1">
                {section.links.map((link) => {
                  const isActive = pathname === link.href || (link.href !== "/admin" && pathname.startsWith(link.href + "/"));
                  return (
                    <Link
                      key={link.name}
                      href={link.href}
                      onClick={() => setNavOpen(false)}
                      className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all ${
                        isActive
                          ? "bg-white/10 text-white shadow-sm"
                          : "text-zinc-400 hover:text-white hover:bg-white/5"
                      }`}
                    >
                      <div className={`${isActive ? "text-white" : "text-zinc-500"}`}>
                        {link.icon}
                      </div>
                      {link.name}
                      {link.href === "/admin/messages" && <ChatUnreadPill />}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
        
        <div className="p-4 border-t border-white/5 bg-[#09090b]">
          {isTeacher ? (
            // A teacher has no student pages to go to: leaving means logging out to the login page.
            <button type="button" onClick={handleLogout} className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-zinc-400 hover:text-white hover:bg-white/5 transition-all w-full text-left">
              {exitIcon}
              Exit to App
            </button>
          ) : (
            <Link href="/dashboard" onClick={() => setNavOpen(false)} className="flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium text-zinc-400 hover:text-white hover:bg-white/5 transition-all w-full">
              {exitIcon}
              Exit to App
            </Link>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col h-dvh overflow-hidden bg-[#09090b]">
        {/* Top Header */}
        <header className="h-14 shrink-0 border-b border-white/5 flex items-center justify-between gap-3 px-4 sm:px-6 lg:px-8 bg-[#09090b]/80 backdrop-blur-md sticky top-0 z-10">
          <div className="flex items-center min-w-0 text-sm font-medium text-zinc-400">
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              className="lg:hidden -ml-2 mr-2 p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/5 shrink-0"
              aria-label="Open menu"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/></svg>
            </button>
            <span className="hidden sm:inline hover:text-white cursor-pointer transition-colors">Admin</span>
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="hidden sm:block mx-2 text-zinc-600 shrink-0"><path d="m9 18 6-6-6-6"/></svg>
            <span className="text-zinc-100 capitalize truncate">
              {/* The page's name, not the number at the end of /admin/exams/12 */}
              {pathname === '/admin' ? 'Overview' : pathname.split('/').filter((part) => part && !/^\d+$/.test(part)).pop()?.replace(/-/g, ' ')}
            </span>
          </div>
          
          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            <ThemeToggle className="w-9 h-9" />
            <div className="flex items-center gap-2 sm:pl-4 sm:border-l border-white/5 relative">
              <div className="hidden sm:flex flex-col items-end">
                <span className="text-sm font-medium text-white leading-none">{user?.first_name || user?.username || 'Super Admin'}</span>
                <span className="text-[10px] text-zinc-500 mt-1 uppercase tracking-wider">Authenticated</span>
              </div>
              <button 
                onClick={() => setDropdownOpen(!dropdownOpen)}
                className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#facc15] to-[#eab308] text-black flex items-center justify-center text-sm font-bold shadow-sm ring-2 ring-[#09090b] uppercase hover:scale-105 transition-transform"
              >
                {user ? (user.first_name?.[0] || user.username?.[0] || "A") : "A"}
              </button>

              {dropdownOpen && (
                <div className="absolute right-0 top-full mt-2 w-48 bg-[#1a1a1a] border border-white/10 rounded-xl shadow-xl py-2 z-50">
                  <div className="px-4 py-2 border-b border-white/10 mb-2">
                    <p className="text-sm font-semibold text-white truncate">{user?.email || user?.phone_number || ''}</p>
                  </div>
                  {!isTeacher && (
                    <Link href="/dashboard" className="block px-4 py-2 text-sm text-zinc-300 hover:bg-white/5 hover:text-white transition-colors">
                      Student Dashboard
                    </Link>
                  )}
                  <button 
                    onClick={handleLogout}
                    className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-red-400/10 transition-colors"
                  >
                    Log Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Content */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 custom-scrollbar">
          <div className="max-w-6xl mx-auto">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
