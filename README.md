# Old Bend guest parking

Self-service page for free Old Bend Parking District guest permits. A visitor enters a plate
(typed, or read from a photo on the phone with Tesseract.js) and a Cloudflare Worker signs in to
the City of Bend permit portal (bendor.cmrpay.com) as the resident and creates the Guest Permit.

- `index.html`: static page on GitHub Pages at parking.beansalad.org.
- `worker/`: Cloudflare Worker (`POST /api/pass {plate, state, start, days}`), deployed by
  `.github/workflows/deploy-worker.yml` on every push that touches `worker/`.

## Secrets (repo Settings > Secrets and variables > Actions)

| Name | What |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare token from the "Edit Cloudflare Workers" template |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account id |
| `CMR_EMAIL` / `CMR_PASSWORD` | Portal login; copied into the Worker's encrypted secrets at deploy |

The portal login is never stored in the repo.

## Portal rules the Worker enforces

- Start date from today to 10 days ahead (Bend time); 1 to 5 day permits (the portal's cycles).
- Refuses to order if the cart total is not $0.
- 10 requests per minute per IP.
