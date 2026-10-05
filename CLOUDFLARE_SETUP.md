# Cloudflare setup

Account: `Brian Via` (`d1d5680013391ca21665add23eee6426`).

| Environment | Worker | D1 binding | Database |
| --- | --- | --- | --- |
| Production | `imessage-mcp-prod` (`messages.brianvia.com`) | `DB` | `imessage-mcp-prod` (`2e220d42-f9af-42c4-a862-1635453af1c7`) |

Only production is deployed. The default env exists for `wrangler dev --local`
(put `API_TOKEN=...` in `apps/api/.dev.vars`).

```sh
pnpm install
cd apps/api
pnpm migrate:prod                      # apply new migrations/ files
pnpm deploy:prod
npx wrangler secret put API_TOKEN --env production < ~/.config/imessage-mcp/token
BASE=https://messages.brianvia.com TOKEN="$(cat ~/.config/imessage-mcp/token)" node smoke.mjs
```

An hourly cron (`17 * * * *`) prunes rows older than the window even if the Mac stops pushing.
