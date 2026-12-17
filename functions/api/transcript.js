/**
 * Cloudflare Pages Function: POST /api/transcript
 * Alternative to the Vercel function in /api — deploy ONE of the two.
 * All logic lives in ../../lib/core.js; this file only adapts the
 * Fetch-style request/response. Secrets (APIFY_TOKEN etc.) are read from
 * the Pages environment, which core.js picks up via process.env — under
 * Cloudflare, bind them as environment variables with the same names and
 * add a `nodejs_compat` flag, or copy the values into a `env` shim.
 */
import { handleTranscript } from "../../lib/core.js";

export async function onRequestPost(context) {
  let body = {};
  try {
    body = await context.request.json();
  } catch {
    body = {};
  }
  // Cloudflare exposes env on context.env; core.js reads process.env.
  if (typeof process !== "undefined" && process.env) {
    for (const k of ["APIFY_TOKEN", "APIFY_ACTOR_ID", "FREE_PER_IP_PER_DAY", "FREE_GLOBAL_PER_DAY", "MAX_VIDEO_SECONDS", "TRANSCRIPT_LANGUAGES"]) {
      if (context.env && context.env[k]) process.env[k] = context.env[k];
    }
  }
  const ip =
    context.request.headers.get("CF-Connecting-IP") ||
    context.request.headers.get("x-forwarded-for") ||
    "unknown";
  const { status, body: out } = await handleTranscript({
    url: (body && body.url) || "",
    ip,
  });
  return new Response(JSON.stringify(out), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
