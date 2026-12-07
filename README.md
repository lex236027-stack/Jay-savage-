# Savage Coaching Vercel app

The marketing site at savagecoachpro.com and the current private preview are separate from this project. The new app provides branded email sign-in at /signin. Trainers use /owner and clients use /client. The Postgres migration keeps client and workspace access private at the database layer.

## Review and test

Run `npm ci` and `npm test`. Tests execute the schema in Postgres through PGlite and use simulated Stripe, Supabase Auth, and Resend HTTP responses for the application flow. These tests are separate from the hosted Stripe sandbox check.

## Stage without changing DNS

1. Create a dedicated Supabase project. Apply `supabase/001_coaching.sql` and keep public sign-ups disabled so the app controls who receives links. The app uses Supabase admin link generation for eligible subscribers and invited clients.
2. Verify the sending domain in Resend. Store its API key and the verified From address as server environment variables. Never commit API keys.
3. Deploy this folder to a Vercel project on an eligible plan. Set the variables in `.env.example` using the staging origin and Stripe sandbox credentials. Use the server-only Supabase service key for fulfillment and linking, and use the buyer's token for all dashboard and client data operations.
4. Register the HTTPS webhook at `/webhooks/stripe` for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, and `customer.subscription.deleted`. Set the endpoint's signing secret in Vercel.
5. Complete a sandbox purchase and verify welcome delivery, branded sign-in, an invitation, two-client isolation, workout progress, check-ins and billing changes. Restore access after a failed renewal settles. A canceled subscription stays canceled.

## Cut over after the hosted test

Attach app.savagecoachpro.com to the Vercel project and replace only the existing app subdomain routing record with the target Vercel returns. Leave apex, www and unrelated records in place. Remove obsolete app verification records only if needed and authorized. Verify both app routes again using the canonical domain. The marketing site's pricing buttons stay unchanged until authenticated delivery works in the hosted sandbox and the live Stripe account is connected.
