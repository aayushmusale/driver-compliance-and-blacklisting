import { ShieldCheck } from "lucide-react";

/** Sign-in, sign-up and "not authorised": an ink brand panel beside a quiet paper column for the form. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="flex flex-col justify-between gap-12 bg-ink px-8 py-10 text-white sm:px-12 lg:min-h-screen lg:py-14">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-[11px] bg-primary"><ShieldCheck className="h-5 w-5" /></div>
          <div className="leading-tight"><div className="font-display text-lg font-semibold tracking-tight">Driver Compliance</div><div className="text-xs text-white/55">Supreme Facilities</div></div>
        </div>
        <div className="max-w-md">
          <h1 className="!mb-5 !text-[2.6rem] !leading-[1.05] text-white sm:!text-5xl">Every driver, every license, one record.</h1>
          <p className="max-w-[44ch] text-[1.05rem] leading-relaxed text-white/70">License validity, blacklist status and eligibility, visible to the people who are responsible for each site and to nobody else.</p>
        </div>
        <p className="hidden text-xs text-white/40 lg:block">Access is limited to registered Supreme Facilities staff.</p>
      </aside>
      <section className="flex flex-col items-center justify-center px-6 py-12 sm:px-12">{children}</section>
    </div>
  );
}
