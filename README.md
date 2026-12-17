# Free YouTube Transcript Generator

A free, no-sign-up web tool: paste a YouTube link → get the full transcript,
copyable and downloadable as `.txt` or `.srt`. The page is also the top of a
funnel — visitors who need bulk work are offered the paid pack (Whop) and a
custom Fiverr service.

## Architecture

```
Browser ──POST /api/transcript {url}──► serverless function
                                          │
                                          ├─ validate URL, rate-limit (in-memory)
                                          ├─ Provider 1: Apify actor
                                          │    youtube-transcript-bulk (nPyhbCUxpqi47xzmK)
                                          │    run-sync-get-dataset-items,
                                          │    async start+poll fallback
                                          └─ Provider 2 (fallback): direct caption-track
                                               fetch (watch page → captionTracks → timedtext)
                                          │
                                          └─► { title, text, srt, segments, meta }
```

- `index.html` — the whole frontend: one static file, no framework, inline
  CSS/JS. Includes SEO meta, Open Graph tags, FAQ + WebApplication JSON-LD,
  a How-it-works section and the upsell block.
- `lib/core.js` — all backend logic (validation, rate limiting, both
  providers, SRT building). Framework-agnostic: returns `{status, body}`.
- `api/transcript.js` — Vercel serverless adapter (deploy this **or** the
  Cloudflare one, not both).
- `functions/api/transcript.js` — Cloudflare Pages Function adapter.
- `dev-server.mjs` — local dev/test server (static files + the same core
  handler). `npm run dev` → http://localhost:8787
- `sitemap.xml`, `robots.txt` — SEO basics.

## Environment variables

| Name | Required | Default | Meaning |
|---|---|---|---|
| `APIFY_TOKEN` | yes (for the Apify provider) | — | Apify **personal API token** (Console → Settings → Integrations). Server-side only; never shipped to the browser. Do **not** use a CLI OAuth token — those expire within hours. |
| `APIFY_ACTOR_ID` | no | `nPyhbCUxpqi47xzmK` | The transcript actor to call. |
| `FREE_PER_IP_PER_DAY` | no | `5` | Max free transcripts per visitor IP per day (UTC). |
| `FREE_GLOBAL_PER_DAY` | no | `150` | Global daily cap across all visitors — the hard budget guard (150 × ~$0.01 ≈ $1.50/day worst case). |
| `MAX_VIDEO_SECONDS` | no | `3600` | Videos longer than 60 minutes are rejected on the free tier. |
| `TRANSCRIPT_LANGUAGES` | no | `en` | Comma-separated caption language preference. |

Rate limits are enforced **before** any provider call, so a blocked request
costs nothing. The counters are in-memory per server instance (best-effort
on serverless); if a hard global limit is ever needed, swap the two Maps in
`lib/core.js` for Vercel KV / Cloudflare KV.

## Deploy

### Vercel
1. Import the repo, framework preset: **Other** (no build step).
2. Set `APIFY_TOKEN` (and optionally the overrides) in Project → Settings →
   Environment Variables.
3. Deploy. `index.html` is served at `/`, the function at `/api/transcript`
   (60 s max duration is set in `vercel.json`).

### Cloudflare Pages
1. Create a Pages project from the repo, no build command, output dir = root.
2. Keep `functions/api/transcript.js`, delete the `api/` folder.
3. Add the same environment variables in the Pages dashboard; enable the
   `nodejs_compat` compatibility flag.
4. Deploy.

### Before launch — one find & replace
`sitemap.xml`, `robots.txt` and the canonical/OG URLs in `index.html` use the
placeholder `https://your-domain-here.com`. Replace it with the real domain
in all three files.

## Upsell links (already wired into the page)

- Bulk pack (Whop, $65 one-time):
  https://whop.com/cliptrack-monitors/products/youtube-comments-transcripts-export/
- Custom job (Fiverr profile): https://www.fiverr.com/marky_1

## Known limitations (verified 2026-12-17)

- **Apify is the working provider.** End-to-end local test: Steve Jobs'
  Stanford address → 12,131 chars / 2,298 words via the actor in ~6 s.
- **The direct caption-track fallback is best-effort only.** YouTube
  currently returns *empty* caption files (HTTP 200, 0 bytes) to many
  datacenter IPs, so from typical serverless egress the fallback often
  cannot deliver; it exists for environments where YouTube answers
  normally and as a zero-cost path when no Apify token is configured.
  Keep `APIFY_TOKEN` set in production.
- The duration limit is checked on the returned transcript (the actor
  derives duration from the captions), so an over-length video still costs
  one actor run (~$0.01) before being rejected. The per-IP and global caps
  bound the total exposure.
- Videos with captions disabled, private or age-restricted videos return a
  clear 422 message; there is no transcript to extract for them.
