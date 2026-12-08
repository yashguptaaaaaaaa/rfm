/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_DEV_AUTH?: string;
  /** "1": the editor runs on the host's own muapi key behind a passcode (no accounts, no wallets). */
  readonly VITE_SOLO?: string;
}
