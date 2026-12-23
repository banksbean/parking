# Old Bend guest parking

Self-service page for free Old Bend Parking District guest permits. A visitor types a plate
and a Cloudflare Worker signs in to the City of Bend permit portal (bendor.cmrpay.com) as the
resident and creates the Guest Permit.

- `index.html`: static page on GitHub Pages at parking.beansalad.org.
- `worker/`: Cloudflare Worker (`POST /api/pass {plate, state, start, days}`), deployed by
  `.github/workflows/deploy-worker.yml` on every push that touches `worker/`.
- `.github/workflows/keep-permitted.yml`: keeps the plate set at the top of the file permitted by
  booking back-to-back 5-day permits, each one the day before it starts. Dates come from
  `scripts/plan-cycle.sh`. If a booking fails, later runs retry and cover the days left. To stop
  it, disable the workflow in the Actions tab.

## Secrets (repo Settings > Secrets and variables > Actions)

| Name | What |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare token from the "Edit Cloudflare Workers" template |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account id |
| `CMR_EMAIL` / `CMR_PASSWORD` | Portal login; copied into the Worker's encrypted secrets at deploy |
| `ADMIN_CODE` | Optional. Long random code that opens `manage.html` |

The portal login is never stored in the repo.

## Portal rules the Worker enforces

- Start date from today to 10 days ahead (Bend time); 1 to 5 day permits (the portal's cycles).
- Refuses to order if the cart total is not $0.
- 10 requests per minute per IP.

## Automatic renewal

Checking "Renew automatically for one year" books the usual 5-day permit and stores the plate in
the Worker's Durable Object (`worker/src/renewals.js`). The Worker then books the next permit just
after midnight on the day the last one runs out, for 365 days in total, and deletes the plate when
the year ends or the guest stops it. A failed booking is retried after 15 minutes, then less often,
up to every 6 hours.

- Guests stop a renewal from the same browser they set it up in. The current permit stays valid.
- The resident can list and stop any renewal at `manage.html` with `ADMIN_CODE`.
- Anyone with the page can turn it on.
- At most 50 plates can renew at once (`MAX_ACTIVE`).
- Renewals need an active Residential Parking permit on the account.
