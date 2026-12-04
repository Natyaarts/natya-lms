"use client";

import { useEffect, useRef, useState } from "react";
import { Circle, Mic, RotateCcw, Square, Video } from "lucide-react";
import { fmtLeft } from "@/lib/exams";
import { primaryBtn, secondaryBtn } from "./ui";

// Long enough for a song or a dance item; a longer one can be recorded with the phone's camera.
const MAX_SECONDS = 15 * 60;

const TYPES = {
  audio: ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"],
  video: ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"],
};

function pickType(kind: "audio" | "video") {
  return TYPES[kind].find((type) => MediaRecorder.isTypeSupported?.(type)) ?? "";
}

function extensionFor(type: string, kind: "audio" | "video") {
  if (type.includes("ogg")) return "ogg";
  if (type.includes("mp4")) return kind === "audio" ? "m4a" : "mp4";
  return "webm";
}

const canRecord = () =>
  typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

type Take = { file: File; url: string };

/**
 * Records sound (or video with sound) in the browser. The student listens to it or watches it,
 * then keeps it or records again. Shows nothing where the browser cannot record.
 */
export default function Recorder({
  kind,
  disabled,
  onKeep,
}: {
  kind: "audio" | "video";
  disabled: boolean;
  onKeep: (file: File) => void;
}) {
  const [state, setState] = useState<"idle" | "starting" | "recording" | "done">("idle");
  const [seconds, setSeconds] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [error, setError] = useState("");
  const [supported, setSupported] = useState(false);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const live = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    // Known only in the browser.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after the first render
    setSupported(canRecord());
  }, []);

  const stopDevices = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };

  useEffect(
    () => () => {
      if (recorder.current?.state === "recording") {
        recorder.current.onstop = null;
        recorder.current.stop();
      }
      stopDevices();
    },
    [],
  );

  useEffect(() => () => {
    if (take) URL.revokeObjectURL(take.url);
  }, [take]);

  useEffect(() => {
    if (state !== "recording") return;
    if (kind === "video" && live.current && stream.current) {
      live.current.srcObject = stream.current;
      void live.current.play().catch(() => undefined);
    }
    const started = Date.now();
    const timer = setInterval(() => {
      const passed = Math.floor((Date.now() - started) / 1000);
      setSeconds(passed);
      if (passed >= MAX_SECONDS) recorder.current?.stop();
    }, 500);
    return () => clearInterval(timer);
  }, [state, kind]);

  if (!supported) return null;

  const start = async () => {
    setError("");
    setTake(null);
    setState("starting");
    try {
      const media = await navigator.mediaDevices.getUserMedia(
        kind === "video"
          ? { audio: true, video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" } }
          : { audio: true },
      );
      stream.current = media;
      const type = pickType(kind);
      const rec = new MediaRecorder(media, {
        ...(type ? { mimeType: type } : {}),
        ...(kind === "video" ? { videoBitsPerSecond: 2_000_000 } : {}),
      });
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      rec.onstop = () => {
        stopDevices();
        const finalType = (rec.mimeType || type || `${kind}/webm`).split(";")[0];
        const blob = new Blob(parts, { type: finalType });
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
        const file = new File([blob], `${kind === "video" ? "video" : "recording"}-${stamp}.${extensionFor(finalType, kind)}`, {
          type: finalType,
        });
        setTake({ file, url: URL.createObjectURL(blob) });
        setState("done");
      };
      recorder.current = rec;
      rec.start(1000);
      setSeconds(0);
      setState("recording");
    } catch (e) {
      stopDevices();
      setState("idle");
      const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
      setError(
        denied
          ? `Please allow this website to use your ${kind === "video" ? "camera and microphone" : "microphone"}, then try again.`
          : "Recording could not start on this device. You can choose a file instead.",
      );
    }
  };

  const keep = () => {
    if (!take) return;
    onKeep(take.file);
    setTake(null);
    setState("idle");
  };

  return (
    <div className="space-y-3 w-full">
      {state === "recording" && (
        <div className="space-y-3">
          {kind === "video" && (
            <video ref={live} muted playsInline className="w-full max-w-md rounded-xl bg-black border border-white/10" aria-label="Camera" />
          )}
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-red-400" role="status">
              <Circle className="w-3 h-3 fill-red-500 text-red-500 animate-pulse" aria-hidden="true" />
              Recording {fmtLeft(seconds * 1000)}
            </span>
            <button type="button" className={primaryBtn} onClick={() => recorder.current?.stop()}>
              <Square className="w-4 h-4" /> Stop
            </button>
          </div>
        </div>
      )}

      {state === "done" && take && (
        <div className="space-y-3">
          {kind === "video" ? (
            <video src={take.url} controls playsInline className="w-full max-w-md rounded-xl bg-black border border-white/10" aria-label="Your recording" />
          ) : (
            <audio src={take.url} controls className="w-full max-w-md" aria-label="Your recording" />
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryBtn} disabled={disabled} onClick={keep}>Use this recording</button>
            <button type="button" className={secondaryBtn} disabled={disabled} onClick={start}>
              <RotateCcw className="w-4 h-4" /> Record again
            </button>
          </div>
        </div>
      )}

      {(state === "idle" || state === "starting") && (
        <button type="button" className={secondaryBtn} disabled={disabled || state === "starting"} onClick={start}>
          {kind === "video" ? <Video className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          {state === "starting" ? "Starting..." : kind === "video" ? "Record a video" : "Record"}
        </button>
      )}
      {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
    </div>
  );
}
