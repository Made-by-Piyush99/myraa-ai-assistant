import { APP_VERSION } from "../lib/gemini.js";

export default function handler(_req, res) {
  res.status(200).json({
    status: "online",
    version: APP_VERSION,
    mode: "vercel-serverless",
    capabilities: {
      serverWs: false,
      directLive: true,
      textChat: true,
      ephemeralToken: true
    },
    timestamp: new Date().toISOString()
  });
}
