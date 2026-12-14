import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function proxy(request: NextRequest) {
  const requestHeaders = new Headers(request.headers);
  let cookiesToApply: { name: string; value: string; options: CookieOptions }[] = [];

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          cookiesToApply = cookiesToSet;
        },
      },
    }
  );

  const {
    data: { user },
    error: authError,
  } = await supabase.auth
    .getUser()
    .catch(() => ({ data: { user: null }, error: null }));

  // Stale session cookie (refresh token revoked/expired/unknown): sign out locally
  // so Supabase queues cookie-clearing via setAll instead of retrying every request.
  if (authError && (authError as { code?: string }).code === "refresh_token_not_found") {
    await supabase.auth.signOut({ scope: "local" }).catch(() => {});
  }

  const { pathname } = request.nextUrl;
  const isLoginPage = pathname === "/admin/login";

  const redirectTo = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
    cookiesToApply.forEach(({ name, value, options }) =>
      res.cookies.set(name, value, options)
    );
    return res;
  };

  if (!isLoginPage && !user) {
    return redirectTo("/admin/login");
  }

  if (isLoginPage && user) {
    return redirectTo("/admin");
  }

  // Trusted by lib/auth.ts to skip a second auth.getUser() network round trip.
  // Always overwritten here, so a client-supplied header can never survive.
  if (user) requestHeaders.set("x-user-id", user.id);
  else requestHeaders.delete("x-user-id");

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  cookiesToApply.forEach(({ name, value, options }) =>
    response.cookies.set(name, value, options)
  );
  return response;
}

export const config = {
  matcher: ["/admin/:path*"],
};
