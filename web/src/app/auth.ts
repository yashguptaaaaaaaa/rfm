/**
 * Who's signed in. Two implementations behind one interface:
 * - Supabase (Google + email link), configured with VITE_SUPABASE_URL and
 *   VITE_SUPABASE_ANON_KEY. Both are public by design; security lives on the server.
 * - Dev sign-in, only under `vite dev` with VITE_DEV_AUTH=1: any email signs in
 *   instantly, and the dev back end trusts it. Never part of a production build.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface Session {
  token: string;
  email: string;
}

export interface AuthClient {
  readonly kind: "supabase" | "dev" | "none";
  session(): Promise<Session | null>;
  /** Called whenever the session changes (sign-in, sign-out, token refresh). */
  onChange(cb: (s: Session | null) => void): void;
  signInWithGoogle(): Promise<void>;
  /** Sends a sign-in link. Resolves when the email is on its way. */
  sendEmailLink(email: string): Promise<void>;
  signOut(): Promise<void>;
}

export class AuthError extends Error {}

/** Back to the page you signed in from (editor or admin) after Google or the email link. */
const RETURN_TO = (): string => `${location.origin}${location.pathname}`;

function friendly(err: { message?: string } | null): string {
  const m = err?.message ?? "";
  if (/SIGNUPS_CLOSED|Database error saving new user/i.test(m)) return "Sign-ups are closed right now. Try again later.";
  if (/rate limit|too many/i.test(m)) return "Too many sign-in emails just now. Wait a few minutes and try again.";
  if (/invalid.*email|email.*invalid/i.test(m)) return "That email address doesn't look right.";
  return m || "Couldn't sign in. Try again.";
}

function supabaseAuth(url: string, anonKey: string): AuthClient {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const toSession = (s: { access_token: string; user: { email?: string | null } } | null): Session | null =>
    s ? { token: s.access_token, email: s.user.email ?? "" } : null;
  return {
    kind: "supabase",
    async session() {
      const { data } = await sb.auth.getSession();
      return toSession(data.session);
    },
    onChange(cb) {
      sb.auth.onAuthStateChange((_event, s) => cb(toSession(s)));
    },
    async signInWithGoogle() {
      const { error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: RETURN_TO() } });
      if (error) throw new AuthError(friendly(error));
    },
    async sendEmailLink(email) {
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: RETURN_TO(), shouldCreateUser: true } });
      if (error) throw new AuthError(friendly(error));
    },
    async signOut() {
      await sb.auth.signOut();
    },
  };
}

/* ---------- dev sign-in: `vite dev` only ---------- */

const DEV_SLOT = "reframe.devSession";

function devAuth(): AuthClient {
  const listeners: ((s: Session | null) => void)[] = [];
  const read = (): Session | null => {
    try {
      const raw = localStorage.getItem(DEV_SLOT);
      return raw ? (JSON.parse(raw) as Session) : null;
    } catch {
      return null;
    }
  };
  const write = (s: Session | null): void => {
    try {
      if (s) localStorage.setItem(DEV_SLOT, JSON.stringify(s));
      else localStorage.removeItem(DEV_SLOT);
    } catch {
      /* storage blocked: session lasts for this page only */
    }
    listeners.forEach((l) => l(s));
  };
  return {
    kind: "dev",
    session: async () => read(),
    onChange: (cb) => listeners.push(cb),
    async signInWithGoogle() {
      write({ token: "dev:google.user@dev.test", email: "google.user@dev.test" });
    },
    async sendEmailLink(email) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AuthError("That email address doesn't look right.");
      // In dev the "link" is instant: you're signed in straight away.
      write({ token: `dev:${email.toLowerCase()}`, email: email.toLowerCase() });
    },
    async signOut() {
      write(null);
    },
  };
}

function noAuth(): AuthClient {
  const fail = async (): Promise<never> => {
    throw new AuthError("Sign-in isn't set up on this copy of re-frame yet.");
  };
  return { kind: "none", session: async () => null, onChange: () => undefined, signInWithGoogle: fail, sendEmailLink: fail, signOut: async () => undefined };
}

export function createAuth(): AuthClient {
  // The desktop app uses the person's own muapi key: no accounts.
  if (import.meta.env.MODE === "desktop" || import.meta.env.VITE_SOLO === "1") return noAuth();
  // Read the flags directly (not through a variable) so builds drop the dev path entirely.
  if (import.meta.env.DEV && import.meta.env.VITE_DEV_AUTH === "1") return devAuth();
  const url = import.meta.env.VITE_SUPABASE_URL;
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
  return url && anon ? supabaseAuth(url, anon) : noAuth();
}
