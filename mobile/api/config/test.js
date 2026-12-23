import { testGeminiConnection, cleanApiKey } from "../../lib/gemini.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const key = cleanApiKey(req.body?.apiKey) || cleanApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY);
  const result = await testGeminiConnection(key);
  res.status(result.status || 200).json(result);
}
