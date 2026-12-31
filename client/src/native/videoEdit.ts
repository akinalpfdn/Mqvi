/**
 * Videos that stay on the phone while they are worked on (video/VideoEditPlugin.kt, VideoEditPlugin.swift). The page only
 * says what is to be done: the phone writes them, in H.264 and AAC, which every client plays.
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { discardFile, fileOfShot } from "./shotCamera";

export type PhoneVideo = {
  path: string;
  name: string;
  /** 0 when the gallery did not say. */
  size: number;
  mimeType: string;
  from: "camera" | "row" | "gallery";
};
/** What a camera or a gallery brings: pictures are read into the page, videos are not. */
export type Media = File | PhoneVideo;
export const isPhoneVideo = (media: Media): media is PhoneVideo => !(media instanceof File);

export type VideoFacts = {
  /** Upright. */
  width: number;
  height: number;
  durationMs: number;
  hasSound: boolean;
  /** Plays everywhere as it is. */
  isPlain: boolean;
  /** Small ones from all over it, and a large first one: JPEGs in base64. */
  frames: string[];
  poster?: string;
};

type Picture = { data: string };
export type VideoLayer =
  /** As large as the video. */
  | Picture
  /** In the pixels of the finished video, turned clockwise in radians. Android gets the file its frames were put into, iOS the sticker. */
  | ({ x: number; y: number; width: number; height: number; turn: number } & (Picture | { frames: string }));

export type VideoJob = {
  path: string;
  startMs: number;
  endMs: number;
  sound: boolean;
  sourceWidth: number;
  sourceHeight: number;
  /** From the upright source's pixels to those of the finished video: a b c d e f, as a canvas takes it. */
  matrix: number[];
  width: number;
  height: number;
  videoBits: number;
  audioBits: number;
  layers: VideoLayer[];
};

type Made = { path: string; size: number; mimeType: string };
type VideoEditPlugin = {
  probe(options: { path: string; frames: number; frameEdge: number; posterEdge: number }): Promise<VideoFacts>;
  render(job: VideoJob): Promise<Made>;
  /** Android: puts a frame of a moving sticker behind the others in `path`, or begins a new file. */
  addFrame(options: Picture & { path?: string; ms: number }): Promise<{ path: string }>;
  /** The same video without the place it was filmed at. */
  copy(options: { path: string }): Promise<Made>;
  cancel(): Promise<void>;
  addListener(event: "videoProgress", handler: (event: { part: number }) => void): Promise<PluginListenerHandle>;
};

export const VideoEdit = registerPlugin<VideoEditPlugin>("VideoEdit");
export const hasVideoEdit = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("VideoEdit");

export type VideoFailure = "cancelled" | "storage" | "failed";
export function videoFailure(err: unknown): VideoFailure {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "cancelled" || code === "storage" ? code : "failed";
}

/** Where a <video> of the page finds it. */
export const urlOfVideo = (video: PhoneVideo) => Capacitor.convertFileSrc(video.path);

/** Reads it into the page. Its file stays. */
export const fileOfVideo = (video: PhoneVideo): Promise<File> => fileOfShot(video);

export const discardVideo = (video: PhoneVideo) => discardFile(video.path);
export const discardVideos = (media: Media[]) => media.filter(isPhoneVideo).forEach(discardVideo);
