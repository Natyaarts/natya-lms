import { describe, expect, it } from "vitest";
import {
  NO_RECORDING_ACCESS_MESSAGE,
  hasRecording,
  recordingAccessErrorMessage,
  recordingAccessPath,
} from "./liveRecordingAccess";

describe("live recording access", () => {
  it("uses the exact refusal message", () => {
    expect(NO_RECORDING_ACCESS_MESSAGE).toBe("You don't have access to this recorded class.");
    expect(recordingAccessErrorMessage(403)).toBe(NO_RECORDING_ACCESS_MESSAGE);
    expect(recordingAccessErrorMessage(404)).toBe(NO_RECORDING_ACCESS_MESSAGE);
  });

  it("does not call other failures a refusal", () => {
    expect(recordingAccessErrorMessage(401)).toBe("Please sign in again.");
    expect(recordingAccessErrorMessage(500)).not.toBe(NO_RECORDING_ACCESS_MESSAGE);
  });

  it("builds the endpoint path", () => {
    expect(recordingAccessPath(42)).toBe("/api/courses/live-classes/42/recording-access/");
  });

  it("shows a recording when the link or the flag is present", () => {
    expect(hasRecording({ recording_url: "https://x/y.mp4" })).toBe(true);
    expect(hasRecording({ recording_url: null, has_recording: true })).toBe(true);
    expect(hasRecording({ recording_url: "", has_recording: false })).toBe(false);
    expect(hasRecording(null)).toBe(false);
  });
});
