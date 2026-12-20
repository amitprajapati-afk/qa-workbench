"use client";

/**
 * The live browser: a bezelled screen showing the latest screencast frame.
 * Frames arrive as base64 JPEG over the WebSocket; an <img> is enough at 60%
 * quality / every 2nd frame and avoids canvas decode work on the main thread.
 */
export function BrowserView({ frame, busy }: { frame: string | null; busy: boolean }) {
  return (
    <div className="flex h-full flex-col rounded-lg border border-seam bg-panel p-3">
      <div className="relative flex-1 overflow-hidden rounded-md bg-ink">
        {frame ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`data:image/jpeg;base64,${frame}`}
            alt="Live browser"
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full items-center justify-center px-8 text-center text-dim">
            {busy
              ? "Waiting for the first frame from the browser."
              : "Describe a test below. The browser appears here as soon as the run starts."}
          </div>
        )}
      </div>
    </div>
  );
}
