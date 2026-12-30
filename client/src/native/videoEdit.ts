/**
 * Videos that stay on the phone while they are worked on (video/VideoEditPlugin.kt, VideoEditPlugin.swift). The page only
 * says what is to be done: the phone writes them, in H.264 and AAC, which every client plays.
 */

import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { fileOfShot, ShotCamera } from "./shotCamera";

export type PhoneVideo = {
  path: string;
  name: string;
  size: number;
  mimeType: string;
  /** Of the camera's and the row's we have a file of our own, which goes when nobody needs it any more. */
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
  /** In the pixels of the finished video, turned clockwise in radians. Android gets it in frames, iOS the file. */
  | ({ x: number; y: number; width: number; height: number; turn: number } & (Picture | { frames: (Picture & { ms: number })[] }));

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

export function discardVideo(video: PhoneVideo) {
  if (video.from !== "gallery") void ShotCamera.discard({ path: video.path }).catch(() => {});
}
export const discardVideos = (media: Media[]) => media.filter(isPhoneVideo).forEach(discardVideo);
