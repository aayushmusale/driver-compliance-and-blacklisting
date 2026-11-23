import { ClerkProvider } from "@clerk/nextjs";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/instrument-sans";
import "./globals.css";

export const metadata = { title: "Driver Compliance Platform", description: "Supreme Facilities Management: driver license compliance and blacklisting" };

// Clerk's forms follow the app's own tokens, so sign-in does not look like a third-party widget.
const clerkAppearance = {
  variables: { colorPrimary: "#c61a09", colorText: "#1f1b18", colorTextSecondary: "#5d554e", colorBackground: "#ffffff", colorInputBackground: "#ffffff", fontFamily: '"Instrument Sans Variable", system-ui, sans-serif', borderRadius: "0.625rem" },
  elements: { cardBox: { boxShadow: "none", border: "none", background: "transparent" }, card: { boxShadow: "none", border: "none", background: "transparent", padding: 0 }, footer: { background: "transparent" }, headerTitle: { fontFamily: '"Bricolage Grotesque Variable", system-ui, sans-serif', letterSpacing: "-0.02em" } },
};

export default function Root({ children }: { children: React.ReactNode }) {
  return (<html lang="en"><body><ClerkProvider appearance={clerkAppearance}>{children}</ClerkProvider></body></html>);
}
