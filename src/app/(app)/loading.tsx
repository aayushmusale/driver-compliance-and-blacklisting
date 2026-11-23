import { Loader2 } from "lucide-react";

// Shown while a page loads, so a slow first load (e.g. right after signing in) never looks like a blank screen.
export default function Loading() {
  return (
    <div className="grid min-h-[60vh] place-items-center text-muted-foreground" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-sm"><Loader2 className="h-5 w-5 animate-spin" />Loading…</div>
    </div>
  );
}
