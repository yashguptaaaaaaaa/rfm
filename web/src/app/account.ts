/** Sign-in card, the wallet chip in the top bar, and the current balance. */
import { AuthError, type AuthClient, type Session } from "./auth";
import { ApiError, fetchMe, type MeInfo } from "./api";
import { formatInr } from "../core/pricing";

export interface AccountEls {
  card: HTMLElement;
  google: HTMLButtonElement;
  form: HTMLFormElement;
  input: HTMLInputElement;
  send: HTMLButtonElement;
  msg: HTMLElement;
  chip: HTMLElement;
  credit: HTMLElement;
  creditText: HTMLElement;
  signout: HTMLButtonElement;
  /** Shown only to admins. */
  adminLink?: HTMLElement;
}

export interface Account {
  readonly session: Session | null;
  readonly me: MeInfo | null;
  /** A fresh access token (refreshed by the auth library when needed). */
  token(): Promise<string | null>;
  refresh(): Promise<void>;
  signOut(): Promise<void>;
}

export function initAccount(auth: AuthClient, els: AccountEls, onChange: () => void): Account {
  let session: Session | null = null;
  let me: MeInfo | null = null;

  function message(text: string | null, tone: "ok" | "error" | "plain" = "plain"): void {
    els.msg.hidden = !text;
    els.msg.textContent = text ?? "";
    els.msg.classList.toggle("is-error", tone === "error");
    els.msg.classList.toggle("is-ok", tone === "ok");
  }

  function render(): void {
    els.chip.hidden = !session;
    if (!me) {
      els.creditText.textContent = session ? "…" : "-";
      els.credit.classList.remove("is-low", "is-out");
    } else {
      // What can be spent now; money held for a running job shows once it settles.
      els.creditText.textContent = formatInr(me.availablePaise);
      els.credit.classList.toggle("is-out", me.availablePaise < 100);
      els.credit.classList.toggle("is-low", me.availablePaise >= 100 && me.availablePaise < 5000);
    }
    if (session) els.signout.title = `Signed in as ${session.email}`;
    if (els.adminLink) els.adminLink.hidden = !(session && me?.isAdmin);
    onChange();
  }

  async function refresh(): Promise<void> {
    if (!session) {
      me = null;
      render();
      return;
    }
    try {
      me = await fetchMe(async () => (await auth.session())?.token ?? null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "SIGN_IN") {
        // The token no longer works on the server: start again cleanly.
        await auth.signOut();
        session = null;
        me = null;
      }
      // Anything else: keep showing the last known balance.
    }
    render();
  }

  els.google.addEventListener("click", async () => {
    message(null);
    els.google.disabled = true;
    try {
      await auth.signInWithGoogle(); // usually leaves the page for Google
    } catch (err) {
      message(err instanceof AuthError ? err.message : "Couldn't start Google sign-in.", "error");
    } finally {
      els.google.disabled = false;
    }
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = els.input.value.trim();
    if (!email) {
      message("Type your email first.", "error");
      return;
    }
    els.send.disabled = true;
    message("Sending…");
    try {
      await auth.sendEmailLink(email);
      if (auth.kind !== "dev") message(`Check your inbox at ${email}. Open the link in this browser to sign in.`, "ok");
      else message(null);
    } catch (err) {
      message(err instanceof AuthError ? err.message : "Couldn't send the link. Try again.", "error");
    } finally {
      els.send.disabled = false;
    }
  });

  els.signout.addEventListener("click", () => void auth.signOut());

  auth.onChange((s) => {
    const changed = s?.email !== session?.email;
    session = s;
    if (changed) {
      me = null;
      message(null);
      void refresh();
    }
  });

  void auth.session().then((s) => {
    session = s;
    void refresh();
  });

  return {
    get session() {
      return session;
    },
    get me() {
      return me;
    },
    token: async () => (await auth.session())?.token ?? null,
    refresh,
    signOut: () => auth.signOut(),
  };
}
