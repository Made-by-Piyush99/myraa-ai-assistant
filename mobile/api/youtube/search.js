import { searchYouTubeVideo } from "../../lib/gemini.js";

export default async function handler(req, res) {
  const query = String(req.query?.q || "").trim();
  const result = await searchYouTubeVideo(query);
  if (!query) return res.status(400).json(result);
  res.status(200).json(result);
}
