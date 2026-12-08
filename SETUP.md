# Going live - your part

Site: **https://re-frame-app.vercel.app** (Vercel project `re-frame`)

Everything below needs your own accounts, card or secret keys, so it's yours to click.
Never paste a key into a chat or a file; only into the website fields named here.
About 30 minutes in total. Do the parts in order.

---

## 1. muapi - the float (5 min)

People pay re-frame in rupees; re-frame pays muapi in dollars from a float you keep there.

1. Sign up at **https://muapi.ai**.
2. Top up **$20-50** to start (Top Up / Billing). Auto top-up is optional; leave it OFF at first.
3. Open **https://muapi.ai/access-keys**, create a key, keep that tab open for step 4.

Rule to live by: **the float must cover what users hold.** The admin page shows both - the
muapi balance and "owed" (every wallet balance at muapi's list price) - and turns amber when
the float is short. Top up muapi before that happens.

## 2. Supabase - accounts and records (10 min)

1. Sign up at **https://supabase.com** and create a **New project**:
   name `re-frame`, region closest to your users (e.g. Mumbai), generate a database
   password and save it in your password manager (we don't need it, but don't lose it).
2. When it's ready, open **Project Settings -> API** and keep the tab open. You'll copy:
   - **Project URL** (looks like `https://abcd1234.supabase.co`)
   - **anon / public** key
   - **service_role** key (secret - treat it like a password)
3. **Database tables** - open **SQL Editor -> New query** and run, in this order:
   - paste all of `reframe/supabase/migrations/0001_wallets.sql` -> **Run**
   - new query, paste all of `reframe/supabase/migrations/0002_admin.sql` -> **Run**

   Each should say "Success. No rows returned". (Or skip this: sign in to Supabase in the
   browser pane and tell me - I'll run them for you.)
4. **Authentication -> URL Configuration**
   - Site URL: `https://re-frame-app.vercel.app`
   - Redirect URLs - add both:
     - `https://re-frame-app.vercel.app/app.html`
     - `https://re-frame-app.vercel.app/admin.html`
5. **Authentication -> Sign In / Providers -> Email**: leave it on (that's the email link).
   Supabase's built-in email only sends a few emails per hour - fine for now.

## 3. Google sign-in (10 min)

1. Go to **https://console.cloud.google.com**, create a project called `re-frame`.
2. **APIs & Services -> OAuth consent screen**: External, app name `re-frame`, your support
   email, save through the steps, then **Publish app** (otherwise only test users can sign in).
3. **APIs & Services -> Credentials -> Create credentials -> OAuth client ID**
   - Application type: **Web application**
   - Authorized redirect URI: `https://<your-project-ref>.supabase.co/auth/v1/callback`
     (your Project URL from 2.2 plus `/auth/v1/callback`)
   - Create, then copy the **Client ID** and **Client secret**.
4. Back in Supabase: **Authentication -> Sign In / Providers -> Google** -> enable, paste the
   Client ID and Client secret -> **Save**.

Google's sign-in screen will say "continue to <ref>.supabase.co". That's cosmetic; a custom
domain can fix it later.

## 4. Vercel - paste the keys (5 min)

Open **https://vercel.com/yahya-8bbb/re-frame/settings/environment-variables** and add each
of these for **Production** (tick Preview too):

| Name | Value |
|---|---|
| `MUAPI_KEY` | your muapi key (1.3) |
| `SUPABASE_URL` | Project URL (2.2) |
| `SUPABASE_ANON_KEY` | anon / public key (2.2) |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role key (2.2) - mark it **Sensitive** |
| `ADMIN_EMAILS` | the email you'll sign in with as host |
| `VITE_SUPABASE_URL` | same as `SUPABASE_URL` |
| `VITE_SUPABASE_ANON_KEY` | same as `SUPABASE_ANON_KEY` |

The two `VITE_` ones are public by design (the browser needs them to show sign-in).

## 5. Tell me "keys added"

I'll redeploy (the `VITE_` values are baked in at build time), check every endpoint, and
then we do the first real runs together. You press Send; each one spends real muapi credit.

Until a payment gateway is connected, people can't add money themselves: the wallet says
"payments open soon". You give someone a balance from the admin page (People -> Add or
remove, with a note). Prices are muapi's cost x your rupee rate x (1 + margin), rounded up
to whole rupees; change the rate and margin on the admin page.

## Later - taking payments

Razorpay or Cashfree (decide which). Both need business KYC, and a Terms / Privacy /
Refund / Contact page on the site. Their webhook credits the wallet once per payment id.
Check GST on the margin with a CA.
