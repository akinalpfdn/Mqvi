import type { BackgroundOptions, BackgroundProcessorWrapper } from "@livekit/track-processors";

type Library = typeof import("@livekit/track-processors");

export type GuardedProcessorOptions = {
  /** Either one; the background until switchTo changes it. */
  background: { blurRadius: number } | { imagePath: string };
  assetPaths: BackgroundOptions["assetPaths"];
  /** A picture went out, after this much work. */
  onFrame: (durationMs: number) => void;
  /** A picture was held back: the model failed on it, or its background is not there. */
  onRefused: () => void;
};

/**
 * LiveKit's background processor with a gate at its exit. On its own it also sends the first frame
 * untouched, frames whose segmentation failed (cut out with the last mask that worked, and reported as
 * processed), and the bare room when the picture for behind the person did not load. Here a frame
 * goes out only with a mask made from that very frame and something to put behind it.
 */
export function createGuardedProcessor(library: Library, options: GuardedProcessorOptions): BackgroundProcessorWrapper {
  class GuardedTransformer extends library.BackgroundTransformer {
    /** The picture is on the graphics card, not just named in the options. */
    private hasPicture = false;
    passed = false;

    override async loadAndSetBackground(path: string) {
      await super.loadAndSetBackground(path);
      if (this.gl && this.options.imagePath === path) this.hasPicture = true;
    }

    override async transform(frame: VideoFrame, controller: TransformStreamDefaultController<VideoFrame>) {
      // Would send this frame as it is, then wait for the page to be painted, which a hidden tab never is.
      this.isFirstFrame = false;
      this.segmentationResults = undefined;
      this.passed = false;
      const gate = {
        enqueue: (picture: VideoFrame) => {
          this.passed = this.segmentationResults !== undefined &&
            (typeof this.options.blurRadius === "number" || this.hasPicture);
          if (this.passed) controller.enqueue(picture);
          else picture.close();
        },
      } as TransformStreamDefaultController<VideoFrame>;
      await super.transform(frame, gate);
    }
  }

  const transformer: GuardedTransformer = new GuardedTransformer({
    ...options.background,
    assetPaths: options.assetPaths,
    // filterTimeMs already contains the segmentation; processingTimeMs counts it twice.
    onFrameProcessed: ({ filterTimeMs }) => {
      if (transformer.passed) options.onFrame(filterTimeMs);
      else options.onRefused();
    },
  });
  return new library.BackgroundProcessorWrapper(transformer, "background-processor");
}
