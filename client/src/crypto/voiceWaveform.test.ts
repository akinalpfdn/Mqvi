// @vitest-environment node
import { expect, it, vi } from "vitest";
import { summarizeVoice, validWaveform, voiceWaveforms } from "../utils/voiceWaveform";
import { encryptFile } from "./fileEncryption";
import { decodePayload, encodePayload } from "./e2eePayload";

vi.mock("../utils/attachmentPreview", () => ({ buildAttachmentPreview: vi.fn() }));

it("carries only the recorded file's envelope in its encrypted message metadata", async () => {
  const clip = new File(["note"], "voice.webm", { type: "audio/webm" });
  const other = new File(["other"], clip.name, { type: clip.type });
  const wave = summarizeVoice(new Float32Array([0, .1, .25, .5]), 4000);
  voiceWaveforms.set(clip, wave);
  const files = await Promise.all([encryptFile(clip), encryptFile(other)]);
  const payload = decodePayload(encodePayload("", files.map((f) => f.meta)));
  expect(payload.file_keys?.[0].waveform).toEqual(wave);
  expect(payload.file_keys?.[1]).not.toHaveProperty("waveform");
  expect(validWaveform(wave)).toBe(true);
  expect(wave.peaks[0]).toBe(0);
  expect(wave.peaks.at(-1)).toBe(100);
});

it("rejects malformed waveforms without breaking legacy attachments", () => {
  const wave = summarizeVoice(new Float32Array(500), 500);
  expect(wave.peaks.every((p) => p === 0)).toBe(true);
  expect(validWaveform(undefined)).toBe(false);
  expect(validWaveform({ ...wave, durationMs: -1 })).toBe(false);
  expect(validWaveform({ ...wave, peaks: [20] })).toBe(false);
  expect(validWaveform({ ...wave, peaks: wave.peaks.map(() => 101) })).toBe(false);
});
