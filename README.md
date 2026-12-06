# Personal Finance

Habit Tracker: follow the [database and API setup steps](docs/habit-tracker.md) before deploying the new module.

A Vite + React personal-finance app backed by Supabase Auth and a Supabase database.

## Run locally

1. Use Node.js 20.19 through 24.x.
2. Copy `.env.example` to `.env.local` and set the two values from **Supabase → Project Settings → API**.
3. Install and start the app:

   ```bash
   npm ci
   npm run dev
   ```

Run the production checks with:

```bash
npm run typecheck
npm run lint
npm run build
```

The build intentionally stops if either required environment variable is missing. This prevents a successful deployment that fails with a blank screen at runtime.

## Deploy to Vercel

1. Import this GitHub repository in Vercel. Vercel will use `npm run build` and publish `dist`.
2. In **Project Settings → Environment Variables**, add these for **Production**, **Preview**, and **Development**:

   | Name | Value |
   | --- | --- |
   | `VITE_SUPABASE_URL` | Your Supabase project URL |
   | `VITE_SUPABASE_ANON_KEY` | Your Supabase anon/publishable key |

   These values are deliberately browser-visible. Do not add `SUPABASE_SERVICE_ROLE_KEY` or any other server secret to a `VITE_` variable.
3. Deploy. Once Vercel supplies your production URL, copy it.
4. In **Supabase → Authentication → URL Configuration**, set the Site URL to that production URL and add these Redirect URLs:

   ```text
   https://your-production-domain.vercel.app
   ```

   Add the exact origin for each custom domain or trusted preview that will handle signup confirmation links.
5. Redeploy after changing environment variables, then test sign-up/sign-in, password reset, and a create/read transaction flow.

## Database migrations

### IPO result editing and PAN removal

1. Apply [20261206150000_remove_demat_pan_storage.sql](supabase/migrations/20261206150000_remove_demat_pan_storage.sql) in the production Supabase SQL Editor. This removes PAN storage and its dedicated Vault key from the live database. Demat accounts and IPO history are preserved.
2. Apply [20261206160000_allow_ipo_result_corrections.sql](supabase/migrations/20261206160000_allow_ipo_result_corrections.sql) before deploying the frontend. In IPO details, test a result correction on or before its listing date, and verify any recorded friend repayment still appears with the original amount received.
3. Apply [20261206170000_manage_repaid_ipo_applications.sql](supabase/migrations/20261206170000_manage_repaid_ipo_applications.sql) to enable Edit and Delete for applications with a recorded friend repayment. Corrections to application funding recalculate linked transactions using the saved receipt. Confirming deletion removes those linked transactions from account balances and preserves the audit history.

### Website and phone sign-in

Apply [20261202110000_finance_companion_sessions.sql](supabase/migrations/20261202110000_finance_companion_sessions.sql) after the finance report migration, then apply [20261203110000_simplify_finance_sign_in.sql](supabase/migrations/20261203110000_simplify_finance_sign_in.sql) before deploying the matching website build.

Sign in with the same email and password on the website and installed app. Each device can stay signed in independently. A fresh website tab asks for sign-in. The app saves its own session across launches. Install it to your Home Screen on iPhone or Android to start on the transaction form at `/mobile`.

Use **Settings → Change password** to update your password with your current password. Under the Supabase **Authentication → Sign In / Providers → Email** settings, enable **Require current password when updating** to enforce the same check on direct Auth requests. [Supabase password security](https://supabase.com/docs/guides/auth/password-security#require-current-password-when-changing-password)

### Administrator password resets

1. Apply [20261206140000_admin_password_resets.sql](supabase/migrations/20261206140000_admin_password_resets.sql) to the production Supabase project.
2. From the project directory, deploy the Edge Function with `supabase functions deploy finance-password-reset --project-ref YOUR_PROJECT_REF --no-verify-jwt`. The function verifies the session with Supabase Auth and checks authorization with the caller's database permissions. It uses Supabase's Edge Function secrets for the privileged Auth operation. [Edge Function authorization](https://supabase.com/docs/guides/functions/auth) · [Edge Function secrets](https://supabase.com/docs/guides/functions/secrets)
3. Deploy the matching frontend. Test **Forgot password?**, then open **Administration → Password reset requests**. Verify the account owner's identity using an established contact method, generate a temporary password, and copy it directly to a private message to that user. Issuing the password closes the request and revokes previous sessions. If the user needs another password, they can submit another request.
4. Sign in as the test user with the temporary password. Only the password-change form should open. Replace the password and sign in again to verify normal access. The temporary password expires after 24 hours. The reset queue is for regular accounts. The pinned administrator needs their existing Supabase account recovery method.

Filter off shows all accounts and remembers the selected accounts for the next time it is turned on.

The SQL migrations in `supabase/migrations` define the finance tables and audit trail. Apply any unapplied migrations to the same Supabase project before testing the deployed app.

For large transaction histories, apply [20261201130000_scale_finance_reads.sql](supabase/migrations/20261201130000_scale_finance_reads.sql) in **Supabase → SQL Editor** after the security migration below. Dashboard, Accounts, Transactions, and Analysis use the new database summaries and pagination once this migration is installed.

For the secured-workspace, recurring automation, transaction editing, and activity-log release, run [20261110120000_secure_workspaces_and_automation.sql](supabase/migrations/20261110120000_secure_workspaces_and_automation.sql) once in **Supabase → SQL Editor**:

1. Open the file and copy its complete contents.
2. Paste it into a new SQL query for the production project and choose **Run**.
3. Sign in to the deployed app using the existing owner account. Its first successful workspace load claims the legacy single-user records and makes them private to that account.
4. Verify a transaction, recurring rule, and Settings → Activity log. Then deploy the matching frontend commit.

Do not deploy the new frontend before this migration has succeeded, because it reads the added recurring and transaction fields.

If that migration has already been run, apply newer migrations in filename order as they are added. The current follow-ups are [20261111110000_fix_workspace_validation_triggers.sql](supabase/migrations/20261111110000_fix_workspace_validation_triggers.sql), [20261111130000_add_detailed_activity_log.sql](supabase/migrations/20261111130000_add_detailed_activity_log.sql), [20261111150000_add_investments.sql](supabase/migrations/20261111150000_add_investments.sql), and [20261111170000_return_investments_to_funding_account.sql](supabase/migrations/20261111170000_return_investments_to_funding_account.sql). They repair validation, add richer audit details, and introduce investment tracking; none deletes finance data.

### Separate email accounts

1. Apply [20261128120000_private_workspaces_per_user.sql](supabase/migrations/20261128120000_private_workspaces_per_user.sql) after the earlier migrations and before deploying the frontend. In **Supabase → SQL Editor**, run the complete file.
2. Sign in once with the original account before opening registrations so it can finish claiming any eligible legacy records.
3. In **Authentication → Sign In / Providers**, enable **Allow new users to sign up**. Keep **Confirm email** on to verify email ownership at signup. Turning it off allows immediate sign-in and marks the address confirmed automatically. [Supabase sign-up settings](https://supabase.com/docs/guides/auth/general-configuration)
4. The website requires at least six characters, a number, and a symbol for signup, Settings password changes, and recovery. In Supabase's email provider settings, match the **Minimum password length** and review **Password requirements**. Hosted Supabase offers presets for additional server-side checks, including a preset that also requires uppercase and lowercase letters. [Supabase password security](https://supabase.com/docs/guides/auth/password-security)
5. Set the **Site URL** to your production website and configure custom SMTP with a verified sender if signup confirmation emails need to reach users outside your Supabase team. For Resend, use the server `smtp.resend.com` on port `465` and a sender on your verified domain. **Forgot password?** uses the administrator queue. [Email delivery setup](https://supabase.com/docs/guides/auth/auth-smtp) · [Resend SMTP settings](https://resend.com/changelog/smtp-service)
6. Deploy the frontend. Test **Create account** using an inbox you control, then verify sign-in, **Settings → Change password**, and **Forgot password?** through to signing in with the new password.

### Single-device session protection

Apply [20261112120000_single_device_sessions.sql](supabase/migrations/20261112120000_single_device_sessions.sql) before deploying the matching frontend. It creates one hashed active-session record per user, adds a restrictive RLS session check to every finance/workspace table, and provides the administrator session-status and sign-out controls.

For the strongest Supabase Auth behavior, if this project is on a Pro plan or higher, also enable **Authentication → Sessions → Single session per user** in Supabase. The app-level guard protects finance data immediately on every plan; the Supabase setting additionally removes old Auth refresh sessions at the platform level.

After the migration is applied, test with two different browsers:

1. Sign in with the same account in browser A, then browser B.
2. Browser A must be returned to sign-in within 15 seconds or when it regains focus, with the replacement message.
3. Before that visual redirect, browser A must already be unable to read or write finance data because the RLS session policy rejects it.
4. In **Settings → Platform administration**, verify the session timestamps, then use **Sign out** to revoke a test user's finance session.

## Athlete Hub screenshots and workout files

Screenshot recognition runs locally with the bundled English Tesseract reader. It checks original, enhanced and sparse-text layouts, pairs metric labels with nearby values, and leaves conflicting readings empty. Review images individually or combine screenshots from one workout. The reader skips identical files in a batch and flags matching saved activities for review.

English metric labels are the supported screenshot format. Users can correct the extracted text and choose the destination. Every import follows **Review → Add info → editable entry form → Save**. For completed activities, users can save the screenshots privately in an expandable group or attach them from the activity page later.

Select a row in **Activities** to open the workout page. FIT, GPX and TCX files can provide timestamped measurements and GPS tracks for timelines and route maps. Run the parser, OCR-layout and recognition regression suite with `npm run test:athlete`, the browser suite with `npm run test:browser`, and the production build with `npm run build`.

To show **Satellite** by default on workouts with GPS data, set `VITE_MAPTILER_KEY` to a MapTiler browser key restricted to your site’s domain, then redeploy. Opening a workout with GPS data requests imagery from MapTiler. The GPS line is drawn locally. [MapTiler key setup](https://docs.maptiler.com/guides/developer/credentials/api-key/)

## Security note

The browser uses the Supabase project URL and publishable key with owner-only row-level security. Keep service-role and secret API keys, database credentials, and SMTP passwords out of Vite variables and Git. Supabase Auth stores password hashes and enforces [authentication rate limits](https://supabase.com/docs/guides/auth/rate-limits).

### Approve the administrator

1. In Supabase **Authentication → Users**, copy the User UID for the administrator account you control.
2. In **SQL Editor**, apply [20261201110000_pin_admin_and_limit_uploads.sql](supabase/migrations/20261201110000_pin_admin_and_limit_uploads.sql) after the Habit Tracker and Athlete Hub migrations.
3. In a new SQL query, replace `YOUR_ADMIN_USER_UID` with that UID and run the following. Supabase returns the approved ID.

   ```sql
   INSERT INTO public.platform_administrators (user_id, approved_at)
   SELECT id, now()
   FROM auth.users
   WHERE id = 'YOUR_ADMIN_USER_UID'::uuid
     AND lower(email) = 'bukkasaivinith2@gmail.com'
     AND email_confirmed_at IS NOT NULL
   ON CONFLICT (user_id) DO UPDATE SET approved_at = EXCLUDED.approved_at
   RETURNING user_id;
   ```

4. Sign out and sign back in. The approved account opens Administration. The migration allows 60 new attachments per minute per account, shared across Habit Tracker and Athlete Hub.
