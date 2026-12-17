# Free YouTube Transcript Generator + Subtitle Downloader

Two free, no-sign-up web tools on one site and one engine:

- `/` — **Transcript Generator**: paste a YouTube link → get the full
  transcript, copyable and downloadable as `.txt` or `.srt`.
- `/youtube-subtitle-downloader/` — **Subtitle Downloader**: paste a YouTube
  link → download the subtitles as `.srt`, `.vtt` or `.txt` (added
  2026-12-17; the subtitle keyword cluster measures ~27K searches/month
  across its head terms, and small tool sites demonstrably rank for it).

Both pages are the top of a funnel — visitors who need bulk work are offered
the paid pack (Whop) and a custom Fiverr service.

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
                                          └─► { title, text, srt, vtt, segments, meta }
```

- `index.html` — the transcript tool frontend: one static file, no
  framework, inline CSS/JS. Includes SEO meta, Open Graph tags,
  WebApplication + FAQPage + HowTo JSON-LD, a How-it-works section, the
  upsell block and a cross-link to the subtitle tool.
- `youtube-subtitle-downloader/index.html` — the subtitle tool frontend,
  same pattern: its own SEO meta, WebApplication + FAQPage + HowTo JSON-LD,
  formats explainer, upsell block, cross-link back. Calls the same
  `/api/transcript` endpoint and downloads the `srt` / `vtt` / `text`
  fields.
- `lib/core.js` — all backend logic (validation, rate limiting, both
  providers, SRT + VTT building). Framework-agnostic: returns
  `{status, body}`.
- `api/transcript.js` — Vercel serverless adapter (deploy this **or** the
  Cloudflare one, not both).
- `functions/api/transcript.js` — Cloudflare Pages Function adapter.
- `dev-server.mjs` — local dev/test server (static files + the same core
  handler). `npm run dev` → http://localhost:8787
- `sitemap.xml`, `robots.txt` — SEO basics; robots.txt explicitly welcomes
  AI crawlers (GPTBot, ClaudeBot, PerplexityBot, …).
- `llms.txt`, `llms-full.txt` — machine-readable descriptions of both tools,
  the free API and the bulk options, for LLM-based search and agents.
- `openapi.json` — OpenAPI 3.1 contract for `POST /api/transcript`, served
  at `/openapi.json` and linked from both pages (`rel="describedby"`).

## AI discoverability

The site is optimised to be found and cited by AI search (ChatGPT Search,
Perplexity, Claude, …), not only by Google:

- `/llms.txt` + `/llms-full.txt` — what the tools do, for whom, inputs and
  outputs, limits, and the paid bulk links (Whop / Fiverr / Apify / MCP).
- `/openapi.json` — the free endpoint as a machine-readable contract an
  agent can call directly (no key; rate limits documented in the spec).
- Full JSON-LD on both pages (WebApplication + FAQPage + HowTo), semantic
  static HTML that reads fine with JavaScript disabled, and explicit
  AI-crawler allowances in `robots.txt`.
- The same engine is exposed to agents as the `get_youtube_transcripts` and
  `download_youtube_subtitles` tools of the monitors MCP server
  (github.com/Mukedlii/monitors-mcp-server, listed on Glama).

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

### Live domain
The canonical/OG URLs in `index.html`, plus `sitemap.xml` and `robots.txt`,
point to the live domain `https://youtube-transcript-tool-theta.vercel.app`.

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
