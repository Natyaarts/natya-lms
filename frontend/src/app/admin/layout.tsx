"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import ChatUnreadPill from "@/components/chat/ChatUnreadPill";
import ThemeToggle from "@/components/theme/ThemeToggle";
import ClassCloseoutGate from "@/components/admin/ClassCloseoutGate";

const NAV_COLLAPSED_KEY = "natya_admin_nav_collapsed";

type NavLink = { name: string; href: string; icon: React.ReactNode };
type NavSection = { title: string; links: NavLink[] };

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
  // Sidebar: quick filter and the sections the admin has folded away (remembered per browser).
  const [navQuery, setNavQuery] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(NAV_COLLAPSED_KEY) || "[]");
      if (Array.isArray(saved)) setCollapsed(saved.filter((t) => typeof t === "string"));
    } catch {}
  }, []);

  const toggleSection = (title: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(title) ? prev.filter((t) => t !== title) : [...prev, title];
      try {
        localStorage.setItem(NAV_COLLAPSED_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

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
    closeouts: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/></svg>,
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
    home: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>,
    programs: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>,
    moments: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="14" height="20" x="5" y="2" rx="2"/><path d="m10 9 5 3-5 3z"/></svg>,
    appBanners: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>,
    chat: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>,
    auditLogs: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8v4l3 3"/><path d="M3.05 11a9 9 0 1 1 .5 4"/><path d="M3 4v7h7"/></svg>,
    billing: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 6v2"/><path d="M12 16v2"/></svg>,
    videoProtection: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>,
    salary: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>,
    plans: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/></svg>,
    lock: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>,
    scale: <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/></svg>,
  };

  const exitIcon = (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-zinc-500 group-hover:text-zinc-300"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/></svg>
  );

  // Role-aware navigation: Super Admin and Admin (is_staff) both get the
  // full admin surface -- Admin/Super Admin: full administrative access.
  // Teacher/Mentor get a narrower, scoped set of pages. Nav is a display
  // convenience only -- the backend (DRF permissions) is what actually
  // enforces access, not this list.
  const isFullAdmin = !!(user?.is_superuser || user?.is_staff);
  const isTeacher = !isFullAdmin && !!user?.is_teacher;
  const isMentor = !isFullAdmin && !isTeacher && !!user?.is_mentor;

  // Full Admin/Super Admin: grouped by job, each page listed once.
  const sections: NavSection[] = isFullAdmin
    ? [
        { title: "", links: [{ name: "Overview", href: "/admin", icon: icons.overview }] },
        {
          title: "People",
          links: [
            { name: "Users", href: "/admin/users", icon: icons.users },
            { name: "Teachers/Mentors", href: "/admin/teachers-mentors", icon: icons.teachersMentors },
            { name: "Onboarding Fields", href: "/admin/onboarding-fields", icon: icons.onboarding },
          ],
        },
        {
          title: "Learning",
          links: [
            { name: "Courses", href: "/admin/courses", icon: icons.courses },
            { name: "Live Classes", href: "/admin/live-classes", icon: icons.liveClasses },
            { name: "Class Reports Due", href: "/admin/class-closeouts", icon: icons.closeouts },
            { name: "Availability", href: "/admin/availability", icon: icons.availability },
            { name: "Exams", href: "/admin/exams", icon: icons.exams },
            { name: "Assignments", href: "/admin/assignments", icon: icons.assignments },
            { name: "Certificates", href: "/admin/certificates", icon: icons.certificates },
          ],
        },
        {
          title: "Sales",
          links: [
            { name: "Orders", href: "/admin/orders", icon: icons.orders },
            { name: "Payments", href: "/admin/payments", icon: icons.payments },
            { name: "Subscriptions", href: "/admin/subscriptions", icon: icons.subscriptions },
            { name: "Subscription Plans", href: "/admin/subscription-plans", icon: icons.plans },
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
            { name: "Teacher Salary", href: "/admin/teacher-salary", icon: icons.salary },
            { name: "Reconciliation", href: "/admin/reconciliation", icon: icons.scale },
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
          title: "Website & App",
          links: [
            { name: "Homepage", href: "/admin/homepage", icon: icons.home },
            { name: "Natya TV", href: "/admin/moments", icon: icons.moments },
            { name: "Programs", href: "/admin/programs", icon: icons.programs },
            { name: "App Banners", href: "/admin/app-banners", icon: icons.appBanners },
          ],
        },
        {
          title: "System",
          links: [
            { name: "Audit Logs", href: "/admin/audit-logs", icon: icons.auditLogs },
            { name: "Video Protection", href: "/admin/video-protection", icon: icons.lock },
          ],
        },
      ]
    : isTeacher
    ? [
        {
          title: "Menu",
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
          title: "Menu",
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

  const roleLabel = user?.is_superuser ? "Super Admin" : isFullAdmin ? "Admin" : isTeacher ? "Teacher" : "Mentor";
  const isLinkActive = (href: string) =>
    pathname === href || (href !== "/admin" && pathname.startsWith(href + "/"));
  const query = navQuery.trim().toLowerCase();
  const visibleSections = query
    ? sections
        .map((sec) => ({ ...sec, links: sec.links.filter((l) => l.name.toLowerCase().includes(query)) }))
        .filter((sec) => sec.links.length > 0)
    : sections;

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
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw] transform transition-transform duration-200 lg:sticky lg:inset-y-auto lg:top-0 lg:z-auto lg:translate-x-0 bg-[#09090b] border-r border-white/[0.06] flex flex-col h-dvh ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        aria-label="Admin navigation"
      >
        {/* Brand */}
        <div className="h-16 px-4 border-b border-white/[0.06] flex items-center justify-between gap-2 shrink-0">
          <Link href={isFullAdmin ? "/admin" : "/admin/courses"} onClick={() => setNavOpen(false)} className="flex items-center gap-3 min-w-0 rounded-lg transition-opacity hover:opacity-90">
            <img src="/icon-192.png" alt="" className="h-8 w-8 rounded-lg shrink-0 shadow-sm" />
            <span className="min-w-0 leading-tight">
              <span className="block text-sm font-semibold tracking-tight text-white truncate">Natya Learning</span>
              <span className="block text-[11px] font-medium text-zinc-500 truncate">{roleLabel} Console</span>
            </span>
          </Link>
          <button
            type="button"
            onClick={() => setNavOpen(false)}
            className="lg:hidden -mr-1 p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
            aria-label="Close menu"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>

        {/* Quick filter (the full admin menu is long) */}
        {isFullAdmin && (
          <div className="px-3 pt-3 shrink-0">
            <label className="relative block">
              <span className="sr-only">Search menu</span>
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              <input
                type="search"
                value={navQuery}
                onChange={(e) => setNavQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setNavQuery(""); }}
                placeholder="Search menu"
                className="w-full h-8 rounded-md bg-white/[0.04] border border-white/[0.06] pl-8 pr-2 text-[13px] text-zinc-200 placeholder:text-zinc-500 outline-none transition-colors focus:border-yellow-400/50 focus:bg-white/[0.06]"
              />
            </label>
          </div>
        )}

        <nav className="flex-1 px-3 py-3 overflow-y-auto custom-scrollbar">
          {visibleSections.length === 0 && (
            <p className="px-3 py-2 text-[13px] text-zinc-500">No menu items match.</p>
          )}
          {visibleSections.map((section) => {
            const hasActive = section.links.some((l) => isLinkActive(l.href));
            const open = !section.title || !!query || hasActive || !collapsed.includes(section.title);
            const collapsible = isFullAdmin && !!section.title && !query;
            return (
              <div key={section.title || "top"} className="mb-3 last:mb-0">
                {section.title && (
                  collapsible ? (
                    <button
                      type="button"
                      onClick={() => toggleSection(section.title)}
                      aria-expanded={open}
                      className="group/sec w-full flex items-center justify-between px-3 py-1 mb-0.5 rounded-md text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-500 hover:text-zinc-300 transition-colors"
                    >
                      {section.title}
                      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={`opacity-60 transition-transform group-hover/sec:opacity-100 ${open ? "" : "-rotate-90"}`} aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                    </button>
                  ) : (
                    <div className="px-3 py-1 mb-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-500">{section.title}</div>
                  )
                )}
                {open && (
                  <div className="space-y-0.5">
                    {section.links.map((link) => {
                      const isActive = isLinkActive(link.href);
                      return (
                        <Link
                          key={link.href + link.name}
                          href={link.href}
                          onClick={() => setNavOpen(false)}
                          aria-current={isActive ? "page" : undefined}
                          className={`group relative flex items-center gap-3 rounded-md px-3 py-[7px] text-[13px] font-medium transition-colors ${
                            isActive
                              ? "bg-white/[0.07] text-white"
                              : "text-zinc-400 hover:text-white hover:bg-white/[0.04]"
                          }`}
                        >
                          {isActive && <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-yellow-400" aria-hidden="true" />}
                          <span className={`shrink-0 transition-colors ${isActive ? "text-yellow-400" : "text-zinc-500 group-hover:text-zinc-300"}`}>
                            {link.icon}
                          </span>
                          <span className="truncate">{link.name}</span>
                          {link.href === "/admin/messages" && <ChatUnreadPill />}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Signed-in user + leave */}
        <div className="shrink-0 border-t border-white/[0.06] p-3 space-y-1 bg-[#09090b]">
          <div className="flex items-center gap-3 px-2 py-1.5 min-w-0">
            <span className="w-8 h-8 shrink-0 rounded-full bg-yellow-400 text-black flex items-center justify-center text-xs font-bold uppercase">
              {user ? (user.first_name?.[0] || user.username?.[0] || "A") : "A"}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block text-[13px] font-medium text-white truncate">{user?.first_name || user?.username || "Admin"}</span>
              <span className="block text-[11px] text-zinc-500 truncate">{roleLabel}</span>
            </span>
          </div>
          {isTeacher ? (
            // A teacher has no student pages to go to: leaving means logging out to the login page.
            <button type="button" onClick={handleLogout} className="group flex items-center gap-3 px-3 py-[7px] rounded-md text-[13px] font-medium text-zinc-400 hover:text-white hover:bg-white/[0.04] transition-colors w-full text-left">
              {exitIcon}
              Exit to App
            </button>
          ) : (
            <Link href="/dashboard" onClick={() => setNavOpen(false)} className="group flex items-center gap-3 px-3 py-[7px] rounded-md text-[13px] font-medium text-zinc-400 hover:text-white hover:bg-white/[0.04] transition-colors w-full">
              {exitIcon}
              Exit to App
            </Link>
          )}
        </div>
      </aside>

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
            <ClassCloseoutGate pathname={pathname} blocking={!isFullAdmin} />
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
