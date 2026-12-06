# Signup and approvals (added)

- **Create account** on the login screen: name, mobile, PIN, and what you are (grower / factory owner / SHG coordinator). No OTP.
- Every self-signup starts as PENDING and cannot log in until approved.
  - SHG coordinator requests are approved by the **admin** (you).
  - Grower and factory-owner requests are approved by any approved **SHG coordinator** (Approvals tab).
  - Approving a coordinator creates a new SHG cluster id for them; an approved grower joins the approving coordinator's cluster.
  - Rejected people can sign up again with corrected details.
- **Admin** is not a database user. Set the login with secrets:
  `npx wrangler secret put ADMIN_PHONE` (e.g. +919876543210) and `npx wrangler secret put ADMIN_PIN`.
  For local dev copy `.dev.vars.example` to `.dev.vars`.
- Existing database? Run `npx wrangler d1 execute cha-saathi-db --remote --file=migrate-approval.sql` once (existing users stay approved).
- Phone numbers are not verified (no OTP). Add Cloudflare rate-limit rules on `/api/login` and `/api/signup` before sharing the URL widely.
