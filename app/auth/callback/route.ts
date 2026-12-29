import { NextResponse, type NextRequest } from "next/server";

import { safeNextPath } from "@/lib/http/next-path";
import { requestOrigin } from "@/lib/http/origin";
import { supabaseServer } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Completes magic-link and OAuth redirects. Not used by password sign-in, which
 * writes the session cookies directly, but it exists from phase 1 so enabling
 * email links later is a configuration change rather than a code change.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const origin = requestOrigin(request);
  const secure = origin.startsWith("https:");
  const code = url.searchParams.get("code");

  // The intended destination normally arrives as `?next=`. Supabase drops that
  // query string when it is not on the redirect allow list, so Google (and any
  // other OAuth provider) round trips also stash it in an `openmi_next` cookie.
  let next = safeNextPath(url.searchParams.get("next"), origin);
  if (url.searchParams.get("next") === null) {
    const cookieNext = request.cookies.get("openmi_next")?.value;
    if (cookieNext) {
      try {
        next = safeNextPath(decodeURIComponent(cookieNext), origin);
      } catch {
        next = safeNextPath(null, origin);
      }
    }
  }

  const oauthError =
    url.searchParams.get("error_description") ?? url.searchParams.get("error");
  let callbackError: string | null = oauthError;

  if (code && !callbackError) {
    const supabase = await supabaseServer();
    if (supabase) {
      const { error: exchangeError } =
        await supabase.auth.exchangeCodeForSession(code);

      if (exchangeError) {
        callbackError = exchangeError.message;
      } else {
        const cookieRef = request.cookies.get("openmi_ref")?.value;
        if (cookieRef) {
          try {
            const decoded = decodeURIComponent(cookieRef).trim();
            if (/^[A-Za-z0-9_-]{3,32}$/.test(decoded)) {
              await supabase.rpc("claim_invite_code", { p_code: decoded });
            }
          } catch {
            // Best-effort attribution; never block sign-in.
          }
        }
      }
    }
  }

  const hasSessionCookie = request.cookies
    .getAll()
    .some(
      (cookie) =>
        cookie.name.startsWith("sb-") && cookie.name.includes("-auth-token")
    );

  const destination =
    callbackError && !hasSessionCookie
      ? new URL("/login", origin)
      : new URL(next, origin);

  if (callbackError) {
    destination.searchParams.delete("saved");
    destination.searchParams.delete("connected");
    destination.searchParams.set("error", callbackError);
    if (!hasSessionCookie && next !== "/chat") {
      destination.searchParams.set("next", next);
    }
  }

  const response = NextResponse.redirect(destination);
  response.headers.set("cache-control", "no-store");
  response.cookies.set("openmi_next", "", {
    httpOnly: false,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
  response.cookies.set("openmi_ref", "", {
    httpOnly: false,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
  return response;
}