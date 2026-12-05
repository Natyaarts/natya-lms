/**
 * Live-class recordings for students: the backend checks recording permission on its
 * own (GET /api/courses/live-classes/<id>/recording-access/ -> { url } or 403), separate
 * from live-class access. Admins, teachers and mentors keep using the class's recording_url.
 */
export const NO_RECORDING_ACCESS_MESSAGE = "You don't have access to this recorded class.";

export function recordingAccessPath(liveClassId: number | string): string {
  return `/api/courses/live-classes/${encodeURIComponent(String(liveClassId))}/recording-access/`;
}

/** Message for a failed recording-access request (403/404 = refused). */
export function recordingAccessErrorMessage(status: number): string {
  if (status === 403 || status === 404) return NO_RECORDING_ACCESS_MESSAGE;
  if (status === 401) return "Please sign in again.";
  return "Could not open this recording. Please try again.";
}

/** A class shows a recording when the server says one exists (with or without the link). */
export function hasRecording(lc: { recording_url?: string | null; has_recording?: boolean } | null | undefined): boolean {
  return Boolean(lc && (lc.recording_url || lc.has_recording));
}
