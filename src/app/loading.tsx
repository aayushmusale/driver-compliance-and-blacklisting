import { Loader2 } from "lucide-react";

// Root fallback (covers the redirect hop right after sign-in).
export default function RootLoading() {
  return (
    <div className="grid min-h-screen place-items-center text-muted-foreground" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-sm"><Loader2 className="h-5 w-5 animate-spin" />Loading…</div>
    </div>
  );
}
