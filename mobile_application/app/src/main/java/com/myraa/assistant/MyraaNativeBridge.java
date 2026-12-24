package com.myraa.assistant;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

public class MyraaNativeBridge {

    private final Context context;
    private final MainActivity activity;
    private final DeviceManager deviceManager;

    public MyraaNativeBridge(Context context) {
        this(context, null);
    }

    public MyraaNativeBridge(Context context, MainActivity activity) {
        this.context = context;
        this.activity = activity;
        this.deviceManager = new DeviceManager(context);
    }

    /**
     * Native Gemini API Key Tester.
     * Uses Google's official models catalog API to authenticate keys instantly
     * plus multi-model generation verification (gemini-2.5-flash / gemini-2.0-flash).
     */
    @JavascriptInterface
    public String testGeminiApiKey(String apiKey) {
        JSONObject res = new JSONObject();
        if (apiKey == null || apiKey.trim().isEmpty()) {
            try {
                res.put("ok", false);
                res.put("error", "API Key khali hai. Kripya apna Google Gemini API Key paste karein.");
            } catch (Exception ignored) {}
            return res.toString();
        }

        String cleanKey = apiKey.trim().replace("\"", "").replace("'", "").replaceAll("\\s+", "");
        long startTime = System.currentTimeMillis();

        boolean catalogAuthOk = false;
        String detectedModel = "gemini-2.5-flash";
        String catalogError = "";

        try {
            URL url = new URL("https://generativelanguage.googleapis.com/v1beta/models?key=" + cleanKey);
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);

            int code = conn.getResponseCode();
            if (code == 200) {
                catalogAuthOk = true;
                String body = readStream(conn.getInputStream());
                if (body.contains("models/gemini-2.5-flash")) {
                    detectedModel = "gemini-2.5-flash";
                } else if (body.contains("models/gemini-2.0-flash")) {
                    detectedModel = "gemini-2.0-flash";
                } else if (body.contains("models/gemini-2.5-pro")) {
                    detectedModel = "gemini-2.5-pro";
                }
            } else if (code == 400 || code == 403) {
                catalogError = readStream(conn.getErrorStream());
                res.put("ok", false);
                res.put("code", code);
                res.put("error", extractErrorMsg(catalogError, "Google AI Studio API Key invalid hai. Kripya sahi key paste karein."));
                return res.toString();
            }
        } catch (Exception e) {
            catalogError = e.getMessage() != null ? e.getMessage() : e.toString();
        }

        String[] testModels = new String[]{detectedModel, "gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-pro"};
        String lastError = catalogError;
        int lastCode = 0;

        for (String model : testModels) {
            try {
                URL url = new URL("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent?key=" + cleanKey);
                HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(8000);
                conn.setDoOutput(true);

                String payload = "{\"contents\":[{\"parts\":[{\"text\":\"ping\"}]}]}";
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payload.getBytes(StandardCharsets.UTF_8));
                    os.flush();
                }

                int code = conn.getResponseCode();
                lastCode = code;
                if (code == 200) {
                    long elapsed = System.currentTimeMillis() - startTime;
                    res.put("ok", true);
                    res.put("model", model);
                    res.put("latencyMs", elapsed);
                    return res.toString();
                } else {
                    lastError = readStream(conn.getErrorStream());
                    if (code == 400 || code == 403) break;
                }
            } catch (Exception e) {
                lastError = e.getMessage() != null ? e.getMessage() : e.toString();
            }
        }

        if (catalogAuthOk) {
            try {
                res.put("ok", true);
                res.put("model", detectedModel);
                res.put("latencyMs", System.currentTimeMillis() - startTime);
                return res.toString();
            } catch (Exception ignored) {}
        }

        try {
            res.put("ok", false);
            res.put("code", lastCode);
            res.put("error", extractErrorMsg(lastError, "Network / Connection error. Check your internet connection."));
        } catch (Exception ignored) {}
        return res.toString();
    }

    /**
     * Native Gemini API Caller with automatic fallback (gemini-2.5-flash -> gemini-2.0-flash -> gemini-2.5-pro).
     */
    @JavascriptInterface
    public String callGeminiNative(String model, String apiKey, String payloadJson) {
        String cleanKey = apiKey != null ? apiKey.trim().replace("\"", "").replace("'", "").replaceAll("\\s+", "") : "";
        String primaryModel = (model != null && !model.isEmpty() && !model.contains("1.5")) ? model : "gemini-2.5-flash";
        String[] fallbackModels = new String[]{
            primaryModel,
            "gemini-2.5-flash",
            "gemini-2.0-flash",
            "gemini-2.5-pro"
        };
        String lastResponse = "";
        for (String m : fallbackModels) {
            try {
                URL url = new URL("https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent?key=" + cleanKey);
                HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(20000);
                conn.setDoOutput(true);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(payloadJson.getBytes(StandardCharsets.UTF_8));
                    os.flush();
                }

                int code = conn.getResponseCode();
                InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
                if (is != null) {
                    lastResponse = readStream(is);
                    if (code == 200 || code == 400 || code == 403) {
                        return lastResponse;
                    }
                }
            } catch (Exception e) {
                lastResponse = "{\"error\":{\"message\":\"" + (e.getMessage() != null ? e.getMessage().replace("\"", "'") : "Network error") + "\"}}";
            }
        }
        return lastResponse.isEmpty() ? "{\"error\":{\"message\":\"No response from Gemini API\"}}" : lastResponse;
    }

    /**
     * Synthesizes speech using Google Gemini TTS (Aoede Studio voice) with PCM-to-WAV wrapping
     * so HTML5 <audio> plays it directly without glitches.
     */
    @JavascriptInterface
    public String synthesizeGeminiSpeech(String text, String apiKey) {
        String cleanKey = apiKey != null ? apiKey.trim().replace("\"", "").replace("'", "").replaceAll("\\s+", "") : "";
        if (cleanKey.isEmpty() || text == null || text.trim().isEmpty()) {
            return null;
        }

        String[] ttsModels = new String[]{"gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts"};
        for (String ttsModel : ttsModels) {
            try {
                URL url = new URL("https://generativelanguage.googleapis.com/v1beta/models/" + ttsModel + ":generateContent?key=" + cleanKey);
                HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(20000);
                conn.setDoOutput(true);

                JSONObject body = new JSONObject();
                JSONArray contents = new JSONArray();
                JSONObject userMsg = new JSONObject();
                JSONArray parts = new JSONArray();
                JSONObject textPart = new JSONObject();
                textPart.put("text", "Speak warmly, softly, and cutely like a friendly AI companion: " + text);
                parts.put(textPart);
                userMsg.put("parts", parts);
                contents.put(userMsg);
                body.put("contents", contents);

                JSONObject genCfg = new JSONObject();
                JSONArray modalities = new JSONArray();
                modalities.put("AUDIO");
                genCfg.put("responseModalities", modalities);

                JSONObject speechCfg = new JSONObject();
                JSONObject voiceCfg = new JSONObject();
                JSONObject prebuilt = new JSONObject();
                prebuilt.put("voiceName", "Aoede");
                voiceCfg.put("prebuiltVoiceConfig", prebuilt);
                speechCfg.put("voiceConfig", voiceCfg);
                genCfg.put("speechConfig", speechCfg);
                body.put("generationConfig", genCfg);

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    os.flush();
                }

                if (conn.getResponseCode() == 200) {
                    String raw = readStream(conn.getInputStream());
                    JSONObject resp = new JSONObject(raw);
                    JSONArray candidates = resp.optJSONArray("candidates");
                    if (candidates != null && candidates.length() > 0) {
                        JSONObject content = candidates.getJSONObject(0).optJSONObject("content");
                        JSONArray resParts = content != null ? content.optJSONArray("parts") : null;
                        if (resParts != null) {
                            for (int i = 0; i < resParts.length(); i++) {
                                JSONObject inline = resParts.getJSONObject(i).optJSONObject("inlineData");
                                if (inline != null && inline.has("data")) {
                                    String b64 = inline.getString("data");
                                    String mime = inline.optString("mimeType", "").toLowerCase();
                                    if (mime.contains("pcm") || mime.contains("l16") || !mime.contains("wav")) {
                                        byte[] pcm = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                                        byte[] wav = wrapPcmAsWav(pcm, 24000, 1, 16);
                                        return android.util.Base64.encodeToString(wav, android.util.Base64.NO_WRAP);
                                    }
                                    return b64;
                                }
                            }
                        }
                    }
                }
            } catch (Exception e) {
                e.printStackTrace();
            }
        }
        return null;
    }

    /**
     * Synthesizes cute neural speech via Piyu's always-on Render Backend (/api/speak).
     * Returns Base64-encoded MP3 audio directly from Java with zero CORS blocking.
     */
    @JavascriptInterface
    public String synthesizeRenderSpeech(String text, String renderBaseUrl, String voice) {
        if (renderBaseUrl == null || renderBaseUrl.trim().length() < 8 || text == null || text.trim().isEmpty()) {
            return null;
        }
        try {
            String base = renderBaseUrl.trim().replaceAll("/+$", "");
            URL url = new URL(base + "/api/speak");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "audio/mpeg, audio/wav, */*");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(25000);
            conn.setDoOutput(true);

            JSONObject payload = new JSONObject();
            payload.put("text", text);
            payload.put("voice", (voice != null && !voice.isEmpty()) ? voice : "myraa_sweet");
            payload.put("lang", "hi");

            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
                os.flush();
            }

            if (conn.getResponseCode() == 200) {
                byte[] audioBytes = readBytes(conn.getInputStream());
                if (audioBytes.length > 200) {
                    return android.util.Base64.encodeToString(audioBytes, android.util.Base64.NO_WRAP);
                }
            }
        } catch (Exception e) {
            e.printStackTrace();
        }
        return null;
    }

    /**
     * Zero-CORS JSON HTTP caller for Render Backend (/health, /api/skydive/plan, /api/chat, /api/memories).
     */
    @JavascriptInterface
    public String callHttpJson(String targetUrl, String method, String payloadJson) {
        JSONObject out = new JSONObject();
        try {
            URL url = new URL(targetUrl);
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            String m = (method != null && !method.isEmpty()) ? method.toUpperCase() : "GET";
            conn.setRequestMethod(m);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);

            if ("POST".equals(m) || "PUT".equals(m)) {
                conn.setDoOutput(true);
                byte[] bytes = (payloadJson != null ? payloadJson : "{}").getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                    os.flush();
                }
            }

            int code = conn.getResponseCode();
            InputStream is = (code >= 200 && code < 300) ? conn.getInputStream() : conn.getErrorStream();
            String body = is != null ? readStream(is) : "{}";
            out.put("ok", code >= 200 && code < 300);
            out.put("status", code);
            out.put("body", body);
        } catch (Exception e) {
            try {
                out.put("ok", false);
                out.put("status", 0);
                out.put("error", e.getMessage() != null ? e.getMessage() : e.toString());
            } catch (Exception ignored) {}
        }
        return out.toString();
    }

    /**
     * Synthesizes speech using Google Colab / Cloudflare Indic LoRA FastAPI Server.
     * Uses crisp timeouts so offline Colab sessions fail fast and fall back cleanly.
     */
    @JavascriptInterface
    public String synthesizeColabSpeech(String text, String colabUrl) {
        String targetUrl = (colabUrl != null && colabUrl.trim().length() > 5)
            ? colabUrl.trim()
            : "https://mistress-mile-showtimes-closed.trycloudflare.com/speak";
        if (text == null || text.trim().isEmpty()) {
            return null;
        }

        try {
            URL url = new URL(targetUrl);
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "audio/wav, audio/*, */*");
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(12000);
            conn.setDoOutput(true);

            JSONObject payload = new JSONObject();
            payload.put("text", text);
            payload.put("lang", "hi");

            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload.toString().getBytes(StandardCharsets.UTF_8));
                os.flush();
            }

            if (conn.getResponseCode() == 200) {
                byte[] wavBytes = readBytes(conn.getInputStream());
                if (wavBytes.length > 200) {
                    return android.util.Base64.encodeToString(wavBytes, android.util.Base64.NO_WRAP);
                }
            }
        } catch (Exception e) {
            e.printStackTrace();
        }
        return null;
    }

    // --- Native Speech Recognition ---

    @JavascriptInterface
    public boolean startNativeListening(String lang) {
        if (activity != null) {
            return activity.startNativeListening(lang);
        }
        return false;
    }

    @JavascriptInterface
    public void stopNativeListening() {
        if (activity != null) {
            activity.stopNativeListening();
        }
    }

    // --- Accessibility & Skydive Touch Controls ---

    @JavascriptInterface
    public boolean isAccessibilityActive() {
        return MyraaAccessibilityService.isServiceRunning();
    }

    @JavascriptInterface
    public void openAccessibilitySettings() {
        deviceManager.openAccessibilitySettings();
    }

    @JavascriptInterface
    public boolean isOverlayActive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return Settings.canDrawOverlays(context);
        }
        return true;
    }

    @JavascriptInterface
    public boolean isOverlayServiceRunning() {
        return MyraaOverlayService.isRunning;
    }

    @JavascriptInterface
    public void openOverlaySettings() {
        deviceManager.openOverlaySettings();
    }

    @JavascriptInterface
    public boolean tap(float x, float y) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performTap(x, y);
    }

    @JavascriptInterface
    public boolean longPress(float x, float y, long durationMs) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performLongPress(x, y, durationMs);
    }

    @JavascriptInterface
    public boolean doubleTap(float x, float y) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performDoubleTap(x, y);
    }

    @JavascriptInterface
    public boolean swipe(float x1, float y1, float x2, float y2, long durationMs) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performSwipe(x1, y1, x2, y2, durationMs);
    }

    @JavascriptInterface
    public boolean scrollDirection(String direction) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.scrollDirection(direction);
    }

    @JavascriptInterface
    public boolean pressHome() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performHome();
    }

    @JavascriptInterface
    public boolean pressBack() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performBack();
    }

    @JavascriptInterface
    public boolean pressRecents() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performRecents();
    }

    @JavascriptInterface
    public boolean pullNotifications() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performNotifications();
    }

    @JavascriptInterface
    public boolean pullQuickSettings() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performQuickSettings();
    }

    @JavascriptInterface
    public boolean takeScreenshot() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.performScreenshot();
    }

    @JavascriptInterface
    public boolean lockScreen() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        if (service != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN);
        }
        return false;
    }

    @JavascriptInterface
    public boolean showPowerDialog() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        if (service != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            return service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_POWER_DIALOG);
        }
        return false;
    }

    @JavascriptInterface
    public boolean toggleSplitScreen() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        if (service != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            return service.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN);
        }
        return false;
    }

    @JavascriptInterface
    public String getServerInfo() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("running", MyraaLocalServer.isServerRunning());
            obj.put("port", MyraaLocalServer.DEFAULT_PORT);
            obj.put("ip", MyraaLocalServer.getLocalIpAddress());
            obj.put("localUrl", "http://localhost:" + MyraaLocalServer.DEFAULT_PORT);
            obj.put("wifiUrl", "http://" + MyraaLocalServer.getLocalIpAddress() + ":" + MyraaLocalServer.DEFAULT_PORT);
        } catch (Exception ignored) {}
        return obj.toString();
    }

    @JavascriptInterface
    public String getScreenInfo() {
        JSONObject obj = new JSONObject();
        try {
            MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
            int[] dims = service != null ? service.getScreenDimensions() : new int[]{1080, 2400};
            obj.put("width", dims[0]);
            obj.put("height", dims[1]);
            obj.put("accessibilityActive", service != null);
        } catch (Exception ignored) {}
        return obj.toString();
    }

    @JavascriptInterface
    public boolean sendWhatsApp(String contactOrNumber, String message) {
        return deviceManager.sendWhatsAppMessage(contactOrNumber, message);
    }

    @JavascriptInterface
    public boolean typeText(String text) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.typeText(text);
    }

    @JavascriptInterface
    public boolean submitInput() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.submitFocusedInput();
    }

    @JavascriptInterface
    public boolean clickByText(String text) {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        return service != null && service.clickByText(text);
    }

    @JavascriptInterface
    public String dumpScreenText() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        if (service != null) {
            return service.dumpScreenText();
        }
        return "Accessibility Service inactive. Please enable in Settings.";
    }

    @JavascriptInterface
    public String dumpInteractiveTree() {
        MyraaAccessibilityService service = MyraaAccessibilityService.getInstance();
        if (service != null) {
            return service.dumpInteractiveTreeJson();
        }
        return "[]";
    }

    @JavascriptInterface
    public boolean openApp(String nameOrPackage) {
        return deviceManager.launchApp(nameOrPackage);
    }

    @JavascriptInterface
    public String getInstalledApps() {
        return deviceManager.getInstalledAppsJson();
    }

    @JavascriptInterface
    public String getLocation() {
        return deviceManager.getLocationJson();
    }

    @JavascriptInterface
    public boolean setFlashlight(boolean enable) {
        return deviceManager.setFlashlight(enable);
    }

    @JavascriptInterface
    public boolean setVolume(int percent) {
        return deviceManager.setVolume(percent);
    }

    @JavascriptInterface
    public String getBattery() {
        return deviceManager.getBatteryJson();
    }

    @JavascriptInterface
    public void vibrate(long durationMs) {
        deviceManager.vibrate(durationMs);
    }

    @JavascriptInterface
    public void speak(String text) {
        deviceManager.speak(text);
    }

    @JavascriptInterface
    public void stopSpeaking() {
        deviceManager.stopSpeaking();
    }

    @JavascriptInterface
    public void setVoiceSettings(float pitch, float rate) {
        deviceManager.setVoiceSettings(pitch, rate);
    }

    @JavascriptInterface
    public void openTtsSettings() {
        deviceManager.openTtsSettings();
    }

    @JavascriptInterface
    public void startFloatingBubble() {
        if (isOverlayActive()) {
            Intent intent = new Intent(context, MyraaOverlayService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent);
            } else {
                context.startService(intent);
            }
        } else {
            openOverlaySettings();
        }
    }

    @JavascriptInterface
    public void stopFloatingBubble() {
        Intent intent = new Intent(context, MyraaOverlayService.class);
        context.stopService(intent);
    }

    @JavascriptInterface
    public String executeMobileTool(String toolName, String argsJson) {
        JSONObject res = new JSONObject();
        try {
            JSONObject args = new JSONObject(argsJson != null && !argsJson.isEmpty() ? argsJson : "{}");
            switch (toolName) {
                case "mobileTap": {
                    float x = (float) args.optDouble("x", 500);
                    float y = (float) args.optDouble("y", 1000);
                    boolean ok = tap(x, y);
                    res.put("success", ok);
                    res.put("result", ok ? "Tapped at (" + x + ", " + y + ")" : "Tap failed. Is accessibility enabled?");
                    break;
                }
                case "mobileLongPress": {
                    float x = (float) args.optDouble("x", 500);
                    float y = (float) args.optDouble("y", 1000);
                    long dur = args.optLong("duration", 700);
                    boolean ok = longPress(x, y, dur);
                    res.put("success", ok);
                    res.put("result", ok ? "Long pressed at (" + x + ", " + y + ")" : "Long press failed");
                    break;
                }
                case "mobileSwipe": {
                    float sx = (float) args.optDouble("startX", 500);
                    float sy = (float) args.optDouble("startY", 1500);
                    float ex = (float) args.optDouble("endX", 500);
                    float ey = (float) args.optDouble("endY", 500);
                    long duration = args.optLong("duration", 300);
                    boolean ok = swipe(sx, sy, ex, ey, duration);
                    res.put("success", ok);
                    res.put("result", ok ? "Swiped successfully" : "Swipe failed. Is accessibility enabled?");
                    break;
                }
                case "mobileScroll": {
                    String dir = args.optString("direction", "down");
                    boolean ok = scrollDirection(dir);
                    res.put("success", ok);
                    res.put("result", ok ? "Scrolled " + dir : "Scroll failed");
                    break;
                }
                case "mobileHome":
                    res.put("success", pressHome());
                    res.put("result", "Navigated to Android Home Screen");
                    break;
                case "mobileBack":
                    res.put("success", pressBack());
                    res.put("result", "Pressed Android Back button");
                    break;
                case "mobileRecents":
                    res.put("success", pressRecents());
                    res.put("result", "Opened Recent Apps");
                    break;
                case "mobileNotifications":
                    res.put("success", pullNotifications());
                    res.put("result", "Pulled down Notifications panel");
                    break;
                case "mobileQuickSettings":
                    res.put("success", pullQuickSettings());
                    res.put("result", "Opened Quick Settings");
                    break;
                case "mobileType": {
                    String txt = args.optString("text", "");
                    boolean ok = typeText(txt);
                    res.put("success", ok);
                    res.put("result", ok ? "Typed: " + txt : "Typing failed. Make sure an input field is visible.");
                    break;
                }
                case "mobileClickText": {
                    String label = args.optString("text", "");
                    boolean ok = clickByText(label);
                    res.put("success", ok);
                    res.put("result", ok ? "Clicked: " + label : "Element '" + label + "' not found.");
                    break;
                }
                case "mobileOpenApp": {
                    String app = args.optString("name", args.optString("app", ""));
                    boolean ok = openApp(app);
                    res.put("success", ok);
                    res.put("result", ok ? "Opened " + app : "Could not find or open " + app);
                    break;
                }
                case "mobileReadScreen":
                    res.put("success", true);
                    res.put("text", dumpScreenText());
                    res.put("result", "Extracted visible screen elements.");
                    break;
                case "mobileInteractiveTree":
                    res.put("success", true);
                    res.put("tree", new JSONArray(dumpInteractiveTree()));
                    break;
                case "mobileLocation":
                    res.put("success", true);
                    res.put("location", new JSONObject(getLocation()));
                    res.put("result", "Retrieved GPS Location.");
                    break;
                case "sendWhatsAppMessage": {
                    String who = args.optString("contactOrNumber", args.optString("target", ""));
                    String msg = args.optString("message", "");
                    boolean ok = sendWhatsApp(who, msg);
                    res.put("success", ok);
                    res.put("result", ok ? "WhatsApp message dispatched to " + who : "Failed to open WhatsApp.");
                    break;
                }
                case "mobileTorch": {
                    boolean on = args.optBoolean("enable", true);
                    boolean ok = setFlashlight(on);
                    res.put("success", ok);
                    res.put("result", on ? "Flashlight turned ON" : "Flashlight turned OFF");
                    break;
                }
                case "mobileVolume": {
                    int pct = args.optInt("percent", 50);
                    boolean ok = setVolume(pct);
                    res.put("success", ok);
                    res.put("result", "Volume adjusted to " + pct + "%");
                    break;
                }
                case "mobileBattery":
                    res.put("success", true);
                    res.put("battery", new JSONObject(getBattery()));
                    break;
                case "mobileScreenshot": {
                    boolean ok = takeScreenshot();
                    res.put("success", ok);
                    res.put("result", ok ? "Screenshot captured" : "Screenshot failed (requires Android 9+)");
                    break;
                }
                case "mobileLockScreen": {
                    boolean ok = lockScreen();
                    res.put("success", ok);
                    res.put("result", ok ? "Screen locked" : "Lock screen action failed");
                    break;
                }
                case "mobilePowerMenu": {
                    boolean ok = showPowerDialog();
                    res.put("success", ok);
                    res.put("result", ok ? "Power menu displayed" : "Power dialog action failed");
                    break;
                }
                case "mobileVibrate":
                    vibrate(args.optLong("duration", 200));
                    res.put("success", true);
                    res.put("result", "Vibrated device");
                    break;
                default:
                    res.put("success", false);
                    res.put("error", "Unknown mobile tool: " + toolName);
            }
        } catch (Exception e) {
            try {
                res.put("success", false);
                res.put("error", e.getMessage());
            } catch (Exception ignored) {}
        }
        return res.toString();
    }

    // --- Helpers ---

    private String readStream(InputStream is) throws Exception {
        if (is == null) return "";
        BufferedReader r = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        String line;
        while ((line = r.readLine()) != null) sb.append(line);
        return sb.toString();
    }

    private byte[] readBytes(InputStream is) throws Exception {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] temp = new byte[8192];
        int read;
        while ((read = is.read(temp)) != -1) {
            buffer.write(temp, 0, read);
        }
        return buffer.toByteArray();
    }

    private String extractErrorMsg(String jsonErr, String fallback) {
        try {
            JSONObject obj = new JSONObject(jsonErr);
            if (obj.has("error") && obj.getJSONObject("error").has("message")) {
                return obj.getJSONObject("error").getString("message");
            }
        } catch (Exception ignored) {}
        return (jsonErr != null && !jsonErr.isEmpty()) ? jsonErr : fallback;
    }

    private byte[] wrapPcmAsWav(byte[] pcmData, int sampleRate, int channels, int bitsPerSample) {
        int byteRate = sampleRate * channels * bitsPerSample / 8;
        int dataLen = pcmData.length;
        int totalDataLen = dataLen + 36;
        byte[] header = new byte[44];
        header[0] = 'R'; header[1] = 'I'; header[2] = 'F'; header[3] = 'F';
        header[4] = (byte) (totalDataLen & 0xff);
        header[5] = (byte) ((totalDataLen >> 8) & 0xff);
        header[6] = (byte) ((totalDataLen >> 16) & 0xff);
        header[7] = (byte) ((totalDataLen >> 24) & 0xff);
        header[8] = 'W'; header[9] = 'A'; header[10] = 'V'; header[11] = 'E';
        header[12] = 'f'; header[13] = 'm'; header[14] = 't'; header[15] = ' ';
        header[16] = 16; header[17] = 0; header[18] = 0; header[19] = 0;
        header[20] = 1; header[21] = 0;
        header[22] = (byte) channels; header[23] = 0;
        header[24] = (byte) (sampleRate & 0xff);
        header[25] = (byte) ((sampleRate >> 8) & 0xff);
        header[26] = (byte) ((sampleRate >> 16) & 0xff);
        header[27] = (byte) ((sampleRate >> 24) & 0xff);
        header[28] = (byte) (byteRate & 0xff);
        header[29] = (byte) ((byteRate >> 8) & 0xff);
        header[30] = (byte) ((byteRate >> 16) & 0xff);
        header[31] = (byte) ((byteRate >> 24) & 0xff);
        header[32] = (byte) (channels * bitsPerSample / 8); header[33] = 0;
        header[34] = (byte) bitsPerSample; header[35] = 0;
        header[36] = 'd'; header[37] = 'a'; header[38] = 't'; header[39] = 'a';
        header[40] = (byte) (dataLen & 0xff);
        header[41] = (byte) ((dataLen >> 8) & 0xff);
        header[42] = (byte) ((dataLen >> 16) & 0xff);
        header[43] = (byte) ((dataLen >> 24) & 0xff);

        byte[] wav = new byte[44 + dataLen];
        System.arraycopy(header, 0, wav, 0, 44);
        System.arraycopy(pcmData, 0, wav, 44, dataLen);
        return wav;
    }
}
