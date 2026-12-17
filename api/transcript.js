/**
 * Vercel serverless function: POST /api/transcript
 * Body: { "url": "https://www.youtube.com/watch?v=..." }
 * All logic lives in ../lib/core.js — this file only adapts req/res.
 */
import { handleTranscript } from "../lib/core.js";

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return String(fwd).split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method not allowed. Use POST." });
    return;
  }
  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  const { status, body: out } = await handleTranscript({
    url: (body && body.url) || "",
    ip: clientIp(req),
  });
  res.status(status).json(out);
}
