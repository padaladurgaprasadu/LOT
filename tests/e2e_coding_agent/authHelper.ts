/**
 * Authentication & Cookie Helper for E2E Tests
 * Supports live /api/auth/signup cookie extraction (getSetCookie())
 * and synthetic JWT cookie generation via lib/auth.ts for in-process route tests.
 */

import { TestAssertionError, createMockNextRequest } from "./framework";
import { loadContractModule } from "./contractLoader";

export interface AuthSessionBundle {
  cookieHeader: string;
  token: string;
  user: {
    id?: string;
    name: string;
    email: string;
    role?: string;
  };
}

export function generateSyntheticUserCredentials(): {
  name: string;
  email: string;
  password: string;
} {
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    name: `LOT E2E ${suffix}`,
    email: `e2e_${suffix}@lot.test`,
    password: `LotE2e!Pass2026#${Math.floor(Math.random() * 900 + 100)}`,
  };
}

export function extractLotSessionToken(headers: Headers): string | null {
  const getSetCookieFn = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies: string[] =
    typeof getSetCookieFn === "function"
      ? getSetCookieFn.call(headers)
      : headers.get("set-cookie")
        ? [headers.get("set-cookie") as string]
        : [];

  for (const cookieStr of setCookies) {
    const match = /(?:^|;\s*)lot_session_token=([^;]+)/.exec(cookieStr);
    if (match) {
      return match[1];
    }
  }
  return null;
}

/**
 * Signs up a fresh synthetic user via live HTTP /api/auth/signup
 * (or in-process route handler if liveUrl is not provided) and returns Cookie header.
 */
export async function signupSyntheticUser(baseUrl?: string): Promise<AuthSessionBundle> {
  const creds = generateSyntheticUserCredentials();
  let res: Response;

  if (baseUrl) {
    res = await fetch(`${baseUrl}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(creds),
      signal: AbortSignal.timeout(10000),
    });
  } else {
    const signupMod = await loadContractModule<{ POST: (req: Request) => Promise<Response> }>(
      "app/api/auth/signup/route.ts",
      ["POST"]
    );
    const req = createMockNextRequest("http://localhost:3000/api/auth/signup", {
      method: "POST",
      headers: { "x-forwarded-for": `10.0.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` },
      body: creds,
    });
    res = await signupMod.POST(req);
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new TestAssertionError(
      `Signup failed with HTTP ${res.status}: ${bodyText.slice(0, 300)}`
    );
  }

  const data = (await res.json()) as { success?: boolean; user?: AuthSessionBundle["user"] };
  const token = extractLotSessionToken(res.headers);
  if (!token) {
    throw new TestAssertionError("Signup succeeded but lot_session_token Set-Cookie was not returned");
  }

  return {
    cookieHeader: `lot_session_token=${token}`,
    token,
    user: data.user || { name: creds.name, email: creds.email, role: "user" },
  };
}

/**
 * Creates a valid signed JWT cookie in-process via lib/auth.ts (for mock NextRequest tests).
 */
export async function createSyntheticAuthCookie(
  overrides: Partial<{ userId: string; email: string; name: string; role: "user" | "admin" | "developer" }> = {}
): Promise<AuthSessionBundle> {
  const authMod = await loadContractModule<{
    signJwt: (payload: {
      userId: string;
      email: string;
      name: string;
      role: "user" | "admin" | "developer";
    }) => string;
  }>("lib/auth.ts", ["signJwt"]);

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const userId = overrides.userId || `e2e_user_${suffix}`;
  const email = overrides.email || `e2e_${suffix}@lot.test`;
  const name = overrides.name || "LOT E2E Tester";
  const role = overrides.role || "user";

  const token = authMod.signJwt({ userId, email, name, role });
  return {
    cookieHeader: `lot_session_token=${token}`,
    token,
    user: { id: userId, name, email, role },
  };
}
