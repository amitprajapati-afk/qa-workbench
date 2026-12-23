"use client";

/**
 * The live browser: a window frame showing the latest screencast frame.
 * Frames arrive as base64 JPEG over the WebSocket; an <img> is enough at 60%
 * quality / every 2nd frame and avoids canvas decode work on the main thread.
 */
export function BrowserView({ frame, busy }: { frame: string | null; busy: boolean }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border-2 border-line bg-card shadow-pop">
      <div className="flex items-center gap-2 border-b-2 border-line bg-sun px-3 py-2">
        <span className="h-3 w-3 rounded-full border-2 border-line bg-coral" />
        <span className="h-3 w-3 rounded-full border-2 border-line bg-card" />
        <span className="h-3 w-3 rounded-full border-2 border-line bg-mint" />
        <span className="ml-2 flex-1 truncate rounded-full border-2 border-line bg-card px-3 py-0.5 font-mono text-xs text-soft">
          {frame ? "Live browser" : "Browser preview"}
        </span>
        {busy && <span className="rounded-full bg-ink px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-sun">Live</span>}
      </div>
      <div className="relative flex-1 overflow-hidden bg-cream/60">
        {frame ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={`data:image/jpeg;base64,${frame}`}
            alt="Live browser"
            className="h-full w-full object-contain"
          />
        ) : busy ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <span className="running-dot h-5 w-5 rounded-full bg-primary" />
            <p className="font-display text-xl font-bold">Starting the browser…</p>
            <p className="text-soft">The first frame shows up in a moment.</p>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-5 px-8 text-center">
            <p className="font-display text-3xl font-extrabold">What should we test today?</p>
            <ol className="grid max-w-xl gap-3 text-left sm:grid-cols-3">
              {[
                ["1", "bg-sky", "Pick a project", "Choose a saved site, or paste any URL."],
                ["2", "bg-pink", "Describe the test", "Write it in plain English, like you'd tell a teammate."],
                ["3", "bg-mint", "Watch it run", "The browser and each step appear live here."],
              ].map(([n, color, title, text]) => (
                <li key={n} className="rise rounded-xl border-2 border-line bg-card p-3 shadow-pop-sm">
                  <span className={`mb-2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-line text-sm font-extrabold ${color}`}>{n}</span>
                  <p className="font-bold">{title}</p>
                  <p className="text-sm text-soft">{text}</p>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
