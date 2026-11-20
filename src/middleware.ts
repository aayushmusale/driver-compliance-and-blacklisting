import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

// Everything needs a Clerk session except the sign-in/up pages and the "not authorised" page.
// Being signed in is not enough: currentUser() still has to find a matching user row.
const isPublic = createRouteMatcher(["/sign-in(.*)", "/sign-up(.*)", "/not-authorised(.*)"]);

export default clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});

export const config = {
  matcher: [
    "/((?!_next|[^?]*\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
