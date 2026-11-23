"use client";

// Any rendering error shows this instead of a blank page.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="grid min-h-screen place-items-center p-6">
      <div className="card max-w-md text-center">
        <h1>Something went wrong</h1>
        <p className="mt-2 text-sm text-muted-foreground">The page could not be loaded{error.digest ? ` (ref ${error.digest})` : ""}. This is usually a short connection problem.</p>
        <div className="mt-4 flex justify-center gap-2">
          <button onClick={() => reset()}>Try again</button>
          <button className="ghost" onClick={() => window.location.assign("/dashboard")}>Go to dashboard</button>
        </div>
      </div>
    </div>
  );
}
