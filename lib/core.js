/**
 * Core logic for the Free YouTube Transcript tool.
 *
 * Framework-agnostic: the Vercel function (api/transcript.js), the
 * Cloudflare Pages function (functions/api/transcript.js) and the local
 * dev server (dev-server.mjs) all call handleTranscript() and translate
 * the result into their platform's response type.
 *
 * Provider chain:
 *   1. Apify actor "youtube-transcript-bulk" (run-sync, async fallback)
 *      — used whenever APIFY_TOKEN is configured.
 *   2. Direct caption-track fetch from the watch page
 *      (ytInitialPlayerResponse -> captionTracks -> timedtext json3)
 *      — used when Apify is not configured or the Apify call fails.
 *
 * The Apify token is read from the APIFY_TOKEN environment variable only.
 * It is never logged and never sent to the client.
 */

const APIFY_API = "https://api.apify.com/v2";
const DEFAULT_ACTOR_ID = "nPyhbCUxpqi47xzmK"; // youtube-transcript-bulk

// ---------------------------------------------------------------- config

function config() {
  const int = (name, fallback) => {
    const v = parseInt(process.env[name] || "", 10);
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    token: (process.env.APIFY_TOKEN || "").trim(),
    actorId: (process.env.APIFY_ACTOR_ID || DEFAULT_ACTOR_ID).trim(),
    perIpPerDay: int("FREE_PER_IP_PER_DAY", 5),
    globalPerDay: int("FREE_GLOBAL_PER_DAY", 150),
    maxVideoSeconds: int("MAX_VIDEO_SECONDS", 3600),
    languages: (process.env.TRANSCRIPT_LANGUAGES || "en")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

// ------------------------------------------------------------ rate limit
// In-memory, per server instance. On serverless platforms this is a
// best-effort guard (each instance counts separately); swap the two Maps
// for a KV store (Vercel KV / Cloudflare KV) if a hard global limit is
// ever needed. Keys roll over at UTC midnight.

const rateBuckets = new Map(); // key -> { day, count }

function rateCheck(key, limit) {
  const day = new Date().toISOString().slice(0, 10);
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.day !== day) {
    bucket = { day, count: 0 };
    rateBuckets.set(key, bucket);
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

// ------------------------------------------------------------- utilities

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const URL_PATTERNS = [
  /(?:youtube\.com\/watch\?[^#]*v=)([A-Za-z0-9_-]{11})/,
  /(?:youtu\.be\/)([A-Za-z0-9_-]{11})/,
  /(?:youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/,
  /(?:youtube\.com\/(?:embed|live|v)\/)([A-Za-z0-9_-]{11})/,
];

export function extractVideoId(value) {
  const v = (value || "").trim();
  if (VIDEO_ID_RE.test(v)) return v;
  for (const pat of URL_PATTERNS) {
    const m = pat.exec(v);
    if (m) return m[1];
  }
  return null;
}

function srtTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export function buildSrt(segments) {
  return segments
    .map((seg, i) => {
      const start = Number(seg.start) || 0;
      const end = start + (Number(seg.duration) || 0);
      const text = (seg.text || "").replace(/\s+/g, " ").trim();
      return `${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text}\n`;
    })
    .join("\n");
}

function vttTime(seconds) {
  return srtTime(seconds).replace(",", ".");
}

export function buildVtt(segments) {
  const cues = segments
    .map((seg) => {
      const start = Number(seg.start) || 0;
      const end = start + (Number(seg.duration) || 0);
      const text = (seg.text || "").replace(/\s+/g, " ").trim();
      return `${vttTime(start)} --> ${vttTime(end)}\n${text}\n`;
    })
    .join("\n");
  return `WEBVTT\n\n${cues}`;
}

async function fetchJson(url, options = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOembed(videoId) {
  try {
    const url =
      "https://www.youtube.com/oembed?format=json&url=" +
      encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const res = await fetchJson(url, {}, 10000);
    if (!res.ok) return { title: "", authorName: "" };
    const data = await res.json();
    return { title: data.title || "", authorName: data.author_name || "" };
  } catch {
    return { title: "", authorName: "" };
  }
}

// ------------------------------------------------------- Apify provider

async function apifySync(cfg, videoUrl) {
  const res = await fetchJson(
    `${APIFY_API}/acts/${cfg.actorId}/run-sync-get-dataset-items`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        videos: [videoUrl],
        languages: cfg.languages,
        includeTimestamps: true,
      }),
    },
    120000
  );
  if (!res.ok) throw new Error(`Apify sync run failed: HTTP ${res.status}`);
  const items = await res.json();
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Apify sync run returned no dataset items");
  }
  return items[0];
}

async function apifyAsync(cfg, videoUrl) {
  const startRes = await fetchJson(`${APIFY_API}/acts/${cfg.actorId}/runs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      videos: [videoUrl],
      languages: cfg.languages,
      includeTimestamps: true,
    }),
  });
  if (!startRes.ok) throw new Error(`Apify run start failed: HTTP ${startRes.status}`);
  const run = (await startRes.json()).data;

  const deadline = Date.now() + 150000;
  let status = run.status;
  while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(status)) {
    if (Date.now() > deadline) throw new Error("Apify run timed out");
    await new Promise((r) => setTimeout(r, 3000));
    const pollRes = await fetchJson(`${APIFY_API}/actor-runs/${run.id}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!pollRes.ok) throw new Error(`Apify run poll failed: HTTP ${pollRes.status}`);
    status = (await pollRes.json()).data.status;
  }
  if (status !== "SUCCEEDED") throw new Error(`Apify run ended with status ${status}`);

  const itemsRes = await fetchJson(
    `${APIFY_API}/datasets/${run.defaultDatasetId}/items?clean=true`,
    { headers: { Authorization: `Bearer ${cfg.token}` } }
  );
  if (!itemsRes.ok) throw new Error(`Apify dataset fetch failed: HTTP ${itemsRes.status}`);
  const items = await itemsRes.json();
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("Apify run produced no dataset items");
  }
  return items[0];
}

async function viaApify(cfg, videoUrl) {
  try {
    return await apifySync(cfg, videoUrl);
  } catch {
    // Sync endpoint can fail on long runs / platform hiccups — fall back
    // to the classic start + poll pattern before giving up on Apify.
    return await apifyAsync(cfg, videoUrl);
  }
}

// ------------------------------------------- direct caption-track route

function extractPlayerResponse(html) {
  const marker = "ytInitialPlayerResponse";
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf("{", idx);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function pickCaptionTrack(tracks, languages) {
  const pref = (t) =>
    languages.some((l) => (t.languageCode || "").toLowerCase().startsWith(l.toLowerCase()));
  return (
    tracks.find((t) => t.kind !== "asr" && pref(t)) ||
    tracks.find((t) => t.kind === "asr" && pref(t)) ||
    tracks.find((t) => t.kind !== "asr") ||
    tracks[0]
  );
}

async function viaCaptions(cfg, videoId) {
  const pageRes = await fetchJson(
    `https://www.youtube.com/watch?v=${videoId}&hl=en`,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
      },
    },
    20000
  );
  if (!pageRes.ok) throw new Error(`Watch page fetch failed: HTTP ${pageRes.status}`);
  const html = await pageRes.text();
  const pr = extractPlayerResponse(html);
  const tracks =
    pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!tracks.length) {
    throw new Error("No captions available for this video");
  }
  const track = pickCaptionTrack(tracks, cfg.languages);
  const timedUrl = track.baseUrl.includes("fmt=")
    ? track.baseUrl
    : `${track.baseUrl}&fmt=json3`;
  const ttRes = await fetchJson(
    timedUrl,
    { headers: { "User-Agent": "Mozilla/5.0" } },
    20000
  );
  if (!ttRes.ok) throw new Error(`Caption track fetch failed: HTTP ${ttRes.status}`);
  const tt = await ttRes.json();
  const segments = [];
  for (const ev of tt.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8 || "").join("").replace(/\n/g, " ").trim();
    if (!text) continue;
    segments.push({
      start: (ev.tStartMs || 0) / 1000,
      duration: (ev.dDurationMs || 0) / 1000,
      text,
    });
  }
  if (!segments.length) throw new Error("Caption track was empty");
  const meta = await fetchOembed(videoId);
  const last = segments[segments.length - 1];
  return {
    status: "ok",
    videoId,
    title: pr?.videoDetails?.title || meta.title,
    authorName: pr?.videoDetails?.author || meta.authorName,
    language: track.languageCode || "",
    isGenerated: track.kind === "asr",
    fullText: segments.map((s) => s.text).join(" "),
    segments,
    videoDurationSeconds: last.start + last.duration,
  };
}

// -------------------------------------------------------------- handler

/**
 * @param {{ url: string, ip: string }} input
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function handleTranscript({ url, ip }) {
  const cfg = config();

  const videoId = extractVideoId(url || "");
  if (!videoId) {
    return {
      status: 400,
      body: { ok: false, error: "That doesn't look like a valid YouTube link. Paste a full video URL." },
    };
  }

  // Rate limits are checked (and counted) before any provider call, so a
  // blocked request never costs anything.
  if (!rateCheck(`ip:${ip || "unknown"}`, cfg.perIpPerDay)) {
    return {
      status: 429,
      body: {
        ok: false,
        error: `Daily free limit reached (${cfg.perIpPerDay} transcripts per day). Need more? Grab the bulk pack below — 25+ videos in one spreadsheet.`,
      },
    };
  }
  if (!rateCheck("global", cfg.globalPerDay)) {
    return {
      status: 429,
      body: {
        ok: false,
        error: "The free tool is at capacity for today. Please try again tomorrow — or use the bulk pack below for large batches.",
      },
    };
  }

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let item = null;
  let source = null;
  let apifyError = null;

  if (cfg.token) {
    try {
      item = await viaApify(cfg, watchUrl);
      source = "apify";
    } catch (e) {
      apifyError = e;
    }
  }
  if (!item) {
    try {
      item = await viaCaptions(cfg, videoId);
      source = "captions";
    } catch (e) {
      const detail = apifyError ? `${apifyError.message}; fallback: ${e.message}` : e.message;
      return {
        status: 422,
        body: {
          ok: false,
          error: "We couldn't get a transcript for this video. It may have captions disabled, be private, or be age-restricted.",
          detail,
        },
      };
    }
  }

  if (item.status && item.status !== "ok") {
    return {
      status: 422,
      body: {
        ok: false,
        error: `No transcript available for this video (${item.error || "captions unavailable"}).`,
      },
    };
  }

  const segments = Array.isArray(item.segments) ? item.segments : [];
  const text = (item.fullText || segments.map((s) => s.text).join(" ")).trim();
  if (!text) {
    return {
      status: 422,
      body: { ok: false, error: "This video's captions came back empty — no transcript to show." },
    };
  }

  const duration = Number(item.videoDurationSeconds) || 0;
  if (duration > cfg.maxVideoSeconds) {
    return {
      status: 413,
      body: {
        ok: false,
        error: `This video is longer than the free limit of ${Math.round(cfg.maxVideoSeconds / 60)} minutes. For long videos and bulk jobs, use the pack below.`,
      },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      source,
      videoId,
      title: item.title || "",
      authorName: item.authorName || "",
      language: item.language || "",
      isGenerated: Boolean(item.isGenerated),
      durationSeconds: duration,
      wordCount: item.wordCount || text.split(/\s+/).length,
      charCount: text.length,
      text,
      srt: buildSrt(segments),
      vtt: buildVtt(segments),
      segments,
    },
  };
}
