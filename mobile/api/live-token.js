import { createEphemeralLiveToken, cleanApiKey, LIVE_PRIMARY_MODEL } from "../lib/gemini.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const serverKey = cleanApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY);
  const clientKey = cleanApiKey(req.body?.apiKey);
  const apiKey = clientKey || serverKey;

  if (!apiKey) {
    return res.status(400).json({
      ok: false,
      error: "No API key provided. Enter your Gemini API key in Settings or set GEMINI_API_KEY in Vercel."
    });
  }

  const tokenRes = await createEphemeralLiveToken(apiKey);
  if (tokenRes.ok) {
    return res.status(200).json(tokenRes);
  }

  // If the server holds the key and ephemeral token creation is unavailable, do NOT leak serverKey.
  if (!clientKey && serverKey) {
    return res.status(200).json({
      ok: false,
      error: tokenRes.error || "Ephemeral token generation failed for server key."
    });
  }

  // When user supplies their own key in browser, allow direct browser Live fallback cleanly.
  return res.status(200).json({
    ok: true,
    directKeyFallback: true,
    model: LIVE_PRIMARY_MODEL,
    apiVersion: "v1beta",
    note: tokenRes.error || "Using client-supplied key for direct Live connection."
  });
}
