# Frontend roadmap

Done:

- [x] Every existing FinSight API endpoint integrated (live mode), with a labelled sample workspace for visitors.
- [x] Server-side session (httpOnly cookie) and same-origin API proxy; no tokens in the browser.
- [x] Node server build, Docker image, docker-compose service, Fly.io config; production security headers.
- [x] Tests for the server session/proxy, API client, money handling and every live page.
- [x] Roles and team management; transactions with search and filters; cash insights; approvals.
- [x] Demo account on the sign-in page; customer directory with statements to download or email.

Next — each needs an API first (see API-GAPS.md):

- [ ] Password or single sign-on accounts and email invitations (people still sign in with a client ID and secret).
- [ ] Match detail with records, currency and signal breakdown in the review queue.
- [ ] Fee / write-off / split decisions, routed through approvals.
- [ ] Stored anomalies with triage, webhooks.

Frontend-only:

- [ ] French and Kinyarwanda translations.
- [ ] Column-mapping preview before upload (needs a preview endpoint).
