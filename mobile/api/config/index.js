import { APP_VERSION, cleanApiKey } from "../../lib/gemini.js";

export default function handler(_req, res) {
  const key = cleanApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || "");
  const masked = key ? `${key.substring(0, 6)}...${key.substring(key.length - 4)}` : "";

  res.status(200).json({
    version: APP_VERSION,
    hasApiKey: Boolean(key),
    apiKeyMasked: masked,
    voice: "Aoede",
    platform: "Vercel Cloud HTTPS",
    serverless: true,
    memoryCount: 3
  });
}
