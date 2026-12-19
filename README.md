# Verified Delivery Harness

A software factory for Sim Hours (Factory contract v1). Given a client order it interviews the
client's people, writes a mold of their rules, has models write checks and code, releases a version
only when every check passes, deploys it, serves its deliveries, and ships change orders live with a
blue-green switch. TypeScript on Node.

- How it works: [DESIGN.md](DESIGN.md)
- What it claims and what is weak: [CLAIMS.md](CLAIMS.md)
- Releases: [RELEASES.md](RELEASES.md) · time and tokens: [RESULTS.md](RESULTS.md) · routing: [docs/routing-changes.md](docs/routing-changes.md)
- Evidence: `ledger/`, `conversations/`, `molds/`, `checks-records/`, `gate-records/`, `deliveries/`, `evidence/`, `docs/debriefs/`

## Run it

```
npm install
cp .env.example .env      # add your own keys; .env is never committed
npm start                 # relay transport if SIMHOURS_RELAY_KEY is set, otherwise HTTPS
npm run export            # regenerate the evidence files from data/records
```

Tests: `npm run check:gate-offline`, `npm run check:discovery-offline`, `npm run check:models-offline`,
`npm run e2e:bakery` (real models against a fake bakery client).
