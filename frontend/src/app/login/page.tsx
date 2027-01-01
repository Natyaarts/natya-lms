"use client";

import Link from "next/link";
import { useState, useEffect } from "react";
import { motion } from "framer-motion";
import CountrySelect from "@/components/CountrySelect";
import { joinPhone } from "@/lib/phone";

// Full page load on purpose (fresh cookies for the next page).
function goTo(url: string) {
  window.location.href = url;
}

type AccountChoice = { id: number; name: string; kind: "own" | "student" };

export default function Login() {
  const [formData, setFormData] = useState({
    identifier: "",
    otp: ""
  });
  
  const [error, setError] = useState("");
  const [step, setStep] = useState(1); // 1 = identifier, 2 = otp
  const [authMethod, setAuthMethod] = useState<'mobile' | 'email'>('mobile');
  const [countryCode, setCountryCode] = useState('+91');

  // Send-OTP button state: `otpLoading` disables the button mid-request
  // (prevents double submissions / duplicate OTPs), `resendCooldown` is a
  // countdown (seconds) after a successful send before "Resend OTP" unlocks.
  const [otpLoading, setOtpLoading] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [devOtp, setDevOtp] = useState("");
  // A parent number linked to more than one account: the accounts to choose from.
  const [accounts, setAccounts] = useState<AccountChoice[] | null>(null);
  const RESEND_COOLDOWN_SECONDS = 30;

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/auth/user/`, { credentials: 'include' })
      .then(res => {
        if (res.ok) {
          res.json().then(data => {
            if (data.is_superuser || data.is_teacher) {
              window.location.href = "/admin";
            } else if (data.is_onboarded === false) {
              window.location.href = "/onboarding";
            } else {
              const searchParams = new URLSearchParams(window.location.search);
              const next = searchParams.get("next");
              if (next && next.startsWith("/")) {
                window.location.href = next;
                return;
              }
              window.location.href = "/dashboard";
            }
          });
        }
      })
      .catch(err => console.error("Auth check failed", err));
  }, []);

  const handleChange = (e: any) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSendOTP = async (e: any) => {
    e.preventDefault();
    // Guard against double-submission: ignore clicks while a request is
    // already in flight or while the resend cooldown hasn't elapsed yet.
    if (otpLoading || resendCooldown > 0) return;

    setError("");
    setOtpLoading(true);

    try {
      const finalIdentifier = authMethod === 'mobile'
        ? joinPhone(countryCode, formData.identifier)
        : formData.identifier;

      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/users/send-otp/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: finalIdentifier }),
        credentials: 'include'
      });

      const data = await res.json();
      if (res.ok) {
        setStep(2);
        setResendCooldown(RESEND_COOLDOWN_SECONDS);
        if (data.dev_otp) {
          setDevOtp(data.dev_otp);
          setFormData(prev => ({ ...prev, otp: data.dev_otp }));
        }
      } else {
        setError(data.error || "Failed to send OTP");
      }
    } catch (err) {
      setError("Failed to connect to the server.");
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOTP = (e: any) => {
    e.preventDefault();
    verifyOTP();
  };

  const verifyOTP = async (accountId?: number) => {
    if (verifyLoading) return;

    setError("");
    setVerifyLoading(true);

    try {
      const finalIdentifier = authMethod === 'mobile'
        ? joinPhone(countryCode, formData.identifier)
        : formData.identifier;

      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/users/verify-otp/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier: finalIdentifier,
          otp: formData.otp,
          can_choose_account: true,
          ...(accountId ? { account_id: accountId } : {}),
        }),
        credentials: 'include'
      });

      const data = await res.json();
      if (res.ok && data.choose_account) {
        setAccounts(data.accounts || []);
        setVerifyLoading(false);
        return;
      }
      if (res.ok) {
        // Fetch user details to determine redirect
        const userRes = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/auth/user/`, { credentials: 'include' });
        if (userRes.ok) {
          const userData = await userRes.json();
          if (userData.is_superuser || userData.is_teacher) {
            goTo("/admin");
            return;
          }
          if (userData.is_onboarded === false) {
            goTo("/onboarding");
            return;
          }
        }
        const searchParams = new URLSearchParams(window.location.search);
        const next = searchParams.get("next");
        if (next && next.startsWith("/")) {
          goTo(next);
          return;
        }
        goTo("/dashboard");
      } else {
        setError(data.error || "Invalid OTP");
        setVerifyLoading(false);
      }
    } catch (err) {
      setError("Failed to connect to the server.");
      setVerifyLoading(false);
    }
  };

  const handleSocialLogin = (provider: string) => {
    let nextParam = "";
    if (typeof window !== "undefined") {
      const searchParams = new URLSearchParams(window.location.search);
      const next = searchParams.get("next");
      if (next) {
        nextParam = `?next=${encodeURIComponent(next)}`;
      }
    }
    window.location.href = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/accounts/${provider}/login/${nextParam}`;
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-black font-sans text-white p-4 sm:p-6 relative overflow-y-auto">
      
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-[#facc15]/10 rounded-full blur-[150px] pointer-events-none" />
      
      <Link href="/" className="mb-6 md:mb-0 md:absolute md:top-8 md:left-8 z-50">
        <img src="/img/logo.png" alt="Natya LMS Logo" className="h-9 sm:h-10 w-auto" />
      </Link>

      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md bg-[#0a0a0a] border border-white/10 rounded-2xl sm:rounded-[2rem] p-5 sm:p-8 relative z-10 shadow-2xl"
      >
        <div className="text-center mb-8">
          <h2 className="text-3xl font-semibold mb-2">Welcome back</h2>
          <p className="text-zinc-400">Sign in to your Natya LMS account.</p>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 text-red-400 p-3 rounded-xl mb-6 text-sm text-center">
            {error}
          </div>
        )}

        <div className="space-y-3 mb-8">
          <button 
            onClick={() => handleSocialLogin('google')}
            className="w-full flex items-center justify-center gap-3 px-4 py-3 bg-white text-black font-medium rounded-full hover:bg-zinc-200 transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 48 48">
              <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8c-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4C12.955 4 4 12.955 4 24s8.955 20 20 20s20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"/><path fill="#FF3D00" d="m6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4C16.318 4 9.656 8.337 6.306 14.691z"/><path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.222 0-9.654-3.343-11.124-8.089l-6.571 4.819C9.656 39.663 16.318 44 24 44z"/><path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002l6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"/>
            </svg>
            Continue with Google
          </button>
        </div>

        <div className="flex items-center gap-4 mb-8">
          <div className="h-px bg-zinc-800 flex-1" />
          <span className="text-zinc-500 text-sm font-medium">OR OTP</span>
          <div className="h-px bg-zinc-800 flex-1" />
        </div>

        {step === 1 ? (
          <form onSubmit={handleSendOTP} className="space-y-4">
            
            <div className="flex gap-2 h-[50px] mb-4">
              <CountrySelect 
                value={countryCode} 
                onChange={setCountryCode} 
              />
              <input 
                type="tel" 
                name="identifier"
                placeholder="Mobile number" 
                required
                value={formData.identifier}
                onChange={handleChange}
                className="flex-1 px-4 py-3 bg-zinc-900 border border-zinc-800 rounded-xl text-white focus:outline-none focus:border-zinc-500 transition-colors h-full"
              />
            </div>
            
            <motion.button
              type="submit"
              disabled={otpLoading}
              whileTap={otpLoading ? undefined : { scale: 0.97 }}
              className="w-full py-3 bg-gradient-to-r from-[#facc15] to-[#a16207] text-black font-semibold rounded-xl hover:opacity-90 transition-opacity mt-2 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:opacity-60 flex items-center justify-center gap-2"
            >
              {otpLoading ? (
                <>
                  <span className="h-4 w-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                  Sending…
                </>
              ) : (
                "Send OTP"
              )}
            </motion.button>
          </form>
        ) : accounts ? (
          <div className="space-y-3" data-testid="account-choice">
            <div className="text-sm text-zinc-400 mb-1">This number is linked to more than one account. Choose one:</div>
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                disabled={verifyLoading}
                onClick={() => verifyOTP(a.id)}
                className="w-full text-left px-4 py-3 bg-zinc-900 border border-zinc-800 rounded-xl hover:border-[#facc15] transition-colors disabled:opacity-60"
              >
                <div className="text-white font-semibold">{a.name}</div>
                <div className="text-xs text-zinc-500">{a.kind === "own" ? "Your own account" : "Student (parent login)"}</div>
              </button>
            ))}
            <button
              type="button"
              onClick={() => { setAccounts(null); setStep(1); setResendCooldown(0); setError(""); setFormData(prev => ({ ...prev, otp: "" })); }}
              className="w-full py-2 text-zinc-400 hover:text-white text-sm transition-colors"
            >
              Use a different number
            </button>
          </div>
        ) : (
          <form onSubmit={handleVerifyOTP} className="space-y-4">
            <div>
              <div className="text-sm text-zinc-400 mb-2">We sent a 6-digit code to {authMethod === 'mobile' ? joinPhone(countryCode, formData.identifier) : formData.identifier}</div>
              {devOtp && (
                <div className="mb-3 px-3 py-2 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 text-xs flex items-center justify-between">
                  <span>Dev Mode OTP: <strong className="text-sm text-yellow-300 font-mono tracking-wider ml-1">{devOtp}</strong></span>
                  <span className="text-zinc-400 text-[11px] font-medium">(Auto-filled)</span>
                </div>
              )}
              <input
                type="text"
                name="otp"
                placeholder="Enter 6-digit OTP"
                required
                maxLength={6}
                value={formData.otp}
                onChange={handleChange}
                className="w-full px-4 py-3 text-center tracking-[0.5em] text-2xl bg-zinc-900 border border-zinc-800 rounded-xl text-white focus:outline-none focus:border-zinc-500 transition-colors"
              />
            </div>

            {/* Resend OTP countdown */}
            <div className="text-center text-sm">
              {resendCooldown > 0 ? (
                <span className="text-zinc-500">
                  Resend OTP in{' '}
                  <span className="text-zinc-300 font-medium tabular-nums">
                    0:{resendCooldown.toString().padStart(2, '0')}
                  </span>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleSendOTP}
                  disabled={otpLoading}
                  className="text-[#facc15] hover:underline font-medium disabled:opacity-50 disabled:no-underline disabled:cursor-not-allowed"
                >
                  {otpLoading ? "Sending…" : "Resend OTP"}
                </button>
              )}
            </div>

            <motion.button
              type="submit"
              disabled={verifyLoading}
              whileTap={verifyLoading ? undefined : { scale: 0.97 }}
              className="w-full py-3 bg-gradient-to-r from-[#facc15] to-[#a16207] text-black font-semibold rounded-xl hover:opacity-90 transition-opacity mt-2 disabled:opacity-60 disabled:cursor-not-allowed disabled:hover:opacity-60 flex items-center justify-center gap-2"
            >
              {verifyLoading ? (
                <>
                  <span className="h-4 w-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                  Verifying…
                </>
              ) : (
                "Verify and Log In"
              )}
            </motion.button>
            <button
              type="button"
              onClick={() => { setStep(1); setResendCooldown(0); setError(""); }}
              className="w-full py-2 text-zinc-400 hover:text-white text-sm transition-colors mt-2"
            >
              Change number/email
            </button>
          </form>
        )}

        <div className="mt-8 text-center text-zinc-500 text-sm">
          New here?{' '}
          <Link href="/register" className="text-white hover:underline font-medium">
            Sign Up
          </Link>
        </div>
      </motion.div>
    </div>
  );
}
