import fs from "fs";
import path from "path";
import { DEFAULT_SEED_MEMORIES } from "../lib/gemini.js";

export default function handler(req, res) {
  if (req.method === "GET") {
    try {
      const memPath = path.join(process.cwd(), "memories.json");
      if (fs.existsSync(memPath)) {
        const list = JSON.parse(fs.readFileSync(memPath, "utf-8"));
        if (Array.isArray(list) && list.length > 0) {
          return res.status(200).json({ memories: list, storage: "browser-local" });
        }
      }
    } catch {
      /* fallback to seed */
    }
    return res.status(200).json({ memories: DEFAULT_SEED_MEMORIES, storage: "browser-local" });
  }

  if (req.method === "POST") {
    const { category, text } = req.body || {};
    if (!text || !String(text).trim()) {
      return res.status(400).json({ ok: false, error: "Memory text is required." });
    }
    const memory = {
      id: Math.random().toString(36).substring(2, 11),
      category: String(category || "preference").trim().toLowerCase(),
      text: String(text).trim(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return res.status(200).json({ ok: true, memory, storage: "browser-local" });
  }

  return res.status(405).json({ ok: false, error: "Method not allowed" });
}
