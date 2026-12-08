/**
 * The wallet dialog: balance, add money, and the history of what moved.
 * Until a payment gateway is connected, adding money only works with test money
 * on the dev back end; elsewhere the dialog says so plainly.
 */
import { formatInr, TOPUP_PRESETS } from "../core/pricing";
import { modelName } from "../core/models";
import { addMoney, ApiError, type MeInfo, type WalletEntryInfo } from "./api";
import type { Account } from "./account";

export interface WalletEls {
  dialog: HTMLDialogElement;
  close: HTMLButtonElement;
  amount: HTMLElement;
  held: HTMLElement;
  form: HTMLFormElement;
  addTitle: HTMLElement;
  presets: HTMLElement;
  input: HTMLInputElement;
  submit: HTMLButtonElement;
  fine: HTMLElement;
  msg: HTMLElement;
  history: HTMLUListElement;
}

export interface Wallet {
  open(): void;
  /** Re-render from the account's latest numbers (call after any refresh). */
  render(): void;
}

const when = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
};

function label(e: WalletEntryInfo): string {
  if (e.kind === "topup") return e.note === "Test money" ? "Added (test money)" : "Added";
  if (e.kind === "adjust") return e.amountPaise > 0 ? `From the host${e.note ? ` · ${e.note.replace(/\s*\(by [^)]*\)$/, "")}` : ""}` : "Corrected by the host";
  return e.note ? `Run · ${modelName(e.note)}` : "Run";
}

export function initWallet(els: WalletEls, account: Account): Wallet {
  let picked: number | null = TOPUP_PRESETS[1] ?? null;
  let busy = false;

  function message(text: string | null, tone: "ok" | "error" | "plain" = "plain"): void {
    els.msg.hidden = !text;
    els.msg.textContent = text ?? "";
    els.msg.classList.toggle("is-error", tone === "error");
    els.msg.classList.toggle("is-ok", tone === "ok");
  }

  /** The amount to add, in paise, or an error to show. */
  function chosen(me: MeInfo): number | string {
    const typed = els.input.value.trim();
    const paise = typed ? Math.round(Number(typed)) * 100 : picked;
    if (paise === null || !Number.isFinite(paise) || paise <= 0) return "Pick or type an amount.";
    if (typed && !Number.isInteger(Number(typed))) return "Whole rupees only.";
    if (paise < me.minTopupPaise || paise > me.maxTopupPaise) {
      return `Add between ${formatInr(me.minTopupPaise)} and ${formatInr(me.maxTopupPaise)}.`;
    }
    return paise;
  }

  function renderPresets(): void {
    const typed = els.input.value.trim() !== "";
    els.presets.replaceChildren(
      ...TOPUP_PRESETS.map((p) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "wallet-preset";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(!typed && picked === p));
        b.textContent = formatInr(p);
        b.addEventListener("click", () => {
          picked = p;
          els.input.value = "";
          message(null);
          render();
        });
        return b;
      }),
    );
  }

  function render(): void {
    const me = account.me;
    els.amount.textContent = me ? formatInr(me.availablePaise) : "-";
    const held = me?.heldPaise ?? 0;
    els.held.hidden = held <= 0;
    els.held.textContent = held > 0 ? `+ ${formatInr(held)} held for a running job` : "";

    const can = me?.canAddMoney === true;
    els.addTitle.textContent = me?.testMoney ? "Add test money" : "Add money";
    renderPresets();
    els.input.disabled = !can || busy;
    els.submit.disabled = !can || busy;
    for (const b of els.presets.querySelectorAll<HTMLButtonElement>("button")) b.disabled = !can || busy;
    const amount = me ? chosen(me) : null;
    els.submit.textContent = busy ? "Adding…" : typeof amount === "number" ? `Add ${formatInr(amount)}` : "Add";
    els.fine.textContent = !me
      ? ""
      : me.testMoney
        ? "Dev back end: this is pretend money for testing. Nothing is charged."
        : can
          ? `Prices are muapi's cost at ₹${me.fxInrPerUsd}/$ plus ${me.markupPct}%, rounded up to whole rupees. Failed runs cost nothing.`
          : "Card and UPI payments open soon. Until then, the host can add money for you.";

    const entries = me?.entries ?? [];
    els.history.replaceChildren(
      ...(entries.length === 0
        ? [Object.assign(document.createElement("li"), { className: "empty-row", textContent: "Nothing yet." })]
        : entries.map((e) => {
            const li = document.createElement("li");
            const what = Object.assign(document.createElement("span"), { className: "what", textContent: label(e) });
            const amt = document.createElement("span");
            amt.className = `amt${e.amountPaise > 0 ? " is-in" : ""}`;
            amt.textContent = `${e.amountPaise > 0 ? "+" : ""}${formatInr(e.amountPaise)}`;
            const at = Object.assign(document.createElement("span"), { className: "when", textContent: when(e.at) });
            li.append(what, amt, at);
            return li;
          })),
    );
  }

  els.input.addEventListener("input", () => {
    message(null);
    render();
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const me = account.me;
    if (!me || busy) return;
    const amount = chosen(me);
    if (typeof amount === "string") {
      message(amount, "error");
      return;
    }
    busy = true;
    message(null);
    render();
    try {
      await addMoney(() => account.token(), amount);
      els.input.value = "";
      await account.refresh();
      message(`Added ${formatInr(amount)}.`, "ok");
    } catch (err) {
      message(err instanceof ApiError ? err.message : "Couldn't add money. Try again.", "error");
    } finally {
      busy = false;
      render();
    }
  });

  els.close.addEventListener("click", () => els.dialog.close());
  // Click on the backdrop closes it.
  els.dialog.addEventListener("click", (e) => {
    if (e.target !== els.dialog) return;
    const r = els.dialog.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) els.dialog.close();
  });

  return {
    open() {
      message(null);
      render();
      if (!els.dialog.open) els.dialog.showModal();
      void account.refresh();
    },
    render,
  };
}
