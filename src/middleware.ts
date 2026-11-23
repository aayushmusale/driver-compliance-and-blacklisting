import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Everything needs a Clerk session except the sign-in/up pages and the "not authorised" page.
// Being signed in is not enough: currentUser() still has to find a matching user row.
const isPublic = createRouteMatcher(["/sign-in(.*)", "/sign-up(.*)", "/not-authorised(.*)"]);

export default clerkMiddleware(async (auth, req) => {
  if (isPublic(req)) return;
  const { userId, redirectToSignIn } = await auth();
  if (userId) return;
  // Signed out: APIs get a clear 401; every page request (including Next's background fetches) is sent to sign-in
  // instead of auth.protect()'s 404, which showed up as a blank page when a sign-in was interrupted.
  if (req.nextUrl.pathname.startsWith("/api")) return new Response("Unauthorized", { status: 401 });
  return redirectToSignIn({ returnBackUrl: req.url });
});

export const config = {
  matcher: [
    "/((?!_next|[^?]*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
