/**
 * MYRAA Mobile Native Bridge Adapter (V2.0)
 * Wraps Android Java @JavascriptInterface `window.MyraaNative` + Cloud Render / Skydive / Voice engines.
 */
window.MobileBridge = {
  isAndroid: function() {
    return typeof window.MyraaNative !== 'undefined';
  },

  isAccessibilityActive: function() {
    if (this.isAndroid()) {
      try {
        return window.MyraaNative.isAccessibilityActive();
      } catch (e) {
        console.error('isAccessibilityActive failed:', e);
      }
    }
    return false;
  },

  openAccessibilitySettings: function() {
    if (this.isAndroid()) {
      window.MyraaNative.openAccessibilitySettings();
    } else {
      alert("Accessibility is only available on an Android device.");
    }
  },

  isOverlayActive: function() {
    if (this.isAndroid()) {
      try {
        return window.MyraaNative.isOverlayActive();
      } catch (e) {
        console.error('isOverlayActive failed:', e);
      }
    }
    return false;
  },

  isOverlayServiceRunning: function() {
    if (this.isAndroid() && typeof window.MyraaNative.isOverlayServiceRunning === 'function') {
      try {
        return window.MyraaNative.isOverlayServiceRunning();
      } catch (e) {}
    }
    return false;
  },

  openOverlaySettings: function() {
    if (this.isAndroid()) {
      window.MyraaNative.openOverlaySettings();
    } else {
      alert("Overlay permission is only available on Android.");
    }
  },

  testGeminiApiKey: function(apiKey) {
    if (this.isAndroid() && typeof window.MyraaNative.testGeminiApiKey === 'function') {
      try {
        return JSON.parse(window.MyraaNative.testGeminiApiKey(apiKey));
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    return null;
  },

  callGeminiNative: function(model, apiKey, payload) {
    if (this.isAndroid() && typeof window.MyraaNative.callGeminiNative === 'function') {
      try {
        var resStr = window.MyraaNative.callGeminiNative(model, apiKey, typeof payload === 'string' ? payload : JSON.stringify(payload));
        return JSON.parse(resStr);
      } catch (e) {
        return { error: { message: e.message } };
      }
    }
    return null;
  },

  callHttpJson: async function(targetUrl, method, payload) {
    var m = (method || 'GET').toUpperCase();
    var bodyStr = payload ? (typeof payload === 'string' ? payload : JSON.stringify(payload)) : '{}';

    if (this.isAndroid() && typeof window.MyraaNative.callHttpJson === 'function') {
      try {
        var raw = window.MyraaNative.callHttpJson(targetUrl, m, bodyStr);
        var parsed = JSON.parse(raw);
        if (parsed && parsed.body) {
          try { parsed.json = JSON.parse(parsed.body); } catch (e) {}
        }
        return parsed;
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    try {
      var opts = { method: m, headers: { 'Content-Type': 'application/json' } };
      if (m === 'POST' || m === 'PUT') opts.body = bodyStr;
      var res = await fetch(targetUrl, opts);
      var json = await res.json().catch(function() { return null; });
      return { ok: res.ok, status: res.status, json: json };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  },

  startNativeListening: function(lang) {
    if (this.isAndroid() && typeof window.MyraaNative.startNativeListening === 'function') {
      try {
        return window.MyraaNative.startNativeListening(lang || 'hi-IN');
      } catch (e) {}
    }
    return false;
  },

  stopNativeListening: function() {
    if (this.isAndroid() && typeof window.MyraaNative.stopNativeListening === 'function') {
      try { window.MyraaNative.stopNativeListening(); } catch (e) {}
    }
  },

  startFloatingBubble: function() {
    if (this.isAndroid()) {
      window.MyraaNative.startFloatingBubble();
    }
  },

  stopFloatingBubble: function() {
    if (this.isAndroid()) {
      window.MyraaNative.stopFloatingBubble();
    }
  },

  // --- Super Touch & Skydive Navigation Actions ---
  tap: function(x, y) {
    if (this.isAndroid()) return window.MyraaNative.tap(x, y);
    console.log('[Dev Mock] Tap at', x, y);
    return true;
  },

  longPress: function(x, y, durationMs) {
    if (this.isAndroid() && typeof window.MyraaNative.longPress === 'function') {
      return window.MyraaNative.longPress(x, y, durationMs || 700);
    }
    return true;
  },

  doubleTap: function(x, y) {
    if (this.isAndroid() && typeof window.MyraaNative.doubleTap === 'function') {
      return window.MyraaNative.doubleTap(x, y);
    }
    return true;
  },

  swipe: function(x1, y1, x2, y2, durationMs) {
    if (this.isAndroid()) return window.MyraaNative.swipe(x1, y1, x2, y2, durationMs || 300);
    console.log('[Dev Mock] Swipe from', x1, y1, 'to', x2, y2);
    return true;
  },

  scrollDirection: function(direction) {
    if (this.isAndroid() && typeof window.MyraaNative.scrollDirection === 'function') {
      return window.MyraaNative.scrollDirection(direction || 'down');
    }
    return true;
  },

  pressHome: function() {
    if (this.isAndroid()) return window.MyraaNative.pressHome();
    return true;
  },

  pressBack: function() {
    if (this.isAndroid()) return window.MyraaNative.pressBack();
    return true;
  },

  pressRecents: function() {
    if (this.isAndroid()) return window.MyraaNative.pressRecents();
    return true;
  },

  pullNotifications: function() {
    if (this.isAndroid()) return window.MyraaNative.pullNotifications();
    return true;
  },

  pullQuickSettings: function() {
    if (this.isAndroid() && typeof window.MyraaNative.pullQuickSettings === 'function') {
      return window.MyraaNative.pullQuickSettings();
    }
    return true;
  },

  typeText: function(text) {
    if (this.isAndroid()) return window.MyraaNative.typeText(text);
    return true;
  },

  submitInput: function() {
    if (this.isAndroid() && typeof window.MyraaNative.submitInput === 'function') {
      return window.MyraaNative.submitInput();
    }
    return true;
  },

  clickByText: function(text) {
    if (this.isAndroid()) return window.MyraaNative.clickByText(text);
    return true;
  },

  takeScreenshot: function() {
    if (this.isAndroid() && typeof window.MyraaNative.takeScreenshot === 'function') {
      return window.MyraaNative.takeScreenshot();
    }
    return true;
  },

  lockScreen: function() {
    if (this.isAndroid() && typeof window.MyraaNative.lockScreen === 'function') {
      return window.MyraaNative.lockScreen();
    }
    return true;
  },

  getServerInfo: function() {
    if (this.isAndroid() && typeof window.MyraaNative.getServerInfo === 'function') {
      try { return JSON.parse(window.MyraaNative.getServerInfo()); } catch (e) {}
    }
    return { running: true, port: 3002, ip: "127.0.0.1", localUrl: "http://localhost:3002", wifiUrl: "http://127.0.0.1:3002" };
  },

  getScreenInfo: function() {
    if (this.isAndroid() && typeof window.MyraaNative.getScreenInfo === 'function') {
      try { return JSON.parse(window.MyraaNative.getScreenInfo()); } catch (e) {}
    }
    return { width: 1080, height: 2400, accessibilityActive: false };
  },

  dumpScreenText: function() {
    if (this.isAndroid()) return window.MyraaNative.dumpScreenText();
    return "Mock Screen Content: WhatsApp, Messages, YouTube";
  },

  dumpInteractiveTree: function() {
    if (this.isAndroid() && typeof window.MyraaNative.dumpInteractiveTree === 'function') {
      try { return JSON.parse(window.MyraaNative.dumpInteractiveTree()); } catch (e) {}
    }
    return [];
  },

  sendWhatsApp: function(contactOrNumber, message) {
    if (this.isAndroid() && typeof window.MyraaNative.sendWhatsApp === 'function') {
      return window.MyraaNative.sendWhatsApp(contactOrNumber, message);
    }
    return true;
  },

  openApp: function(nameOrPackage) {
    if (this.isAndroid()) return window.MyraaNative.openApp(nameOrPackage);
    return true;
  },

  getLocation: function() {
    if (this.isAndroid()) {
      try { return JSON.parse(window.MyraaNative.getLocation()); } catch (e) { return { success: false, error: e.message }; }
    }
    return { success: true, latitude: 28.6139, longitude: 77.2090, accuracy: 10 };
  },

  setFlashlight: function(enable) {
    if (this.isAndroid()) return window.MyraaNative.setFlashlight(enable);
    return true;
  },

  setVolume: function(percent) {
    if (this.isAndroid()) return window.MyraaNative.setVolume(percent);
    return true;
  },

  getBattery: function() {
    if (this.isAndroid()) {
      try { return JSON.parse(window.MyraaNative.getBattery()); } catch (e) { return { success: false, error: e.message }; }
    }
    return { success: true, level: 85, isCharging: false };
  },

  vibrate: function(durationMs) {
    if (this.isAndroid()) window.MyraaNative.vibrate(durationMs || 80);
  },

  // --- Cute Voice Pipeline ---
  speak: async function(text, pitch, rate) {
    if (!text || !text.trim()) return;
    var cleanText = text.replace(/[*#_~`]/g, '').trim();

    var p = parseFloat(pitch || localStorage.getItem('MYRAA_VOICE_PITCH') || '1.28');
    var s = parseFloat(rate || localStorage.getItem('MYRAA_VOICE_SPEED') || '1.00');
    var engine = localStorage.getItem('MYRAA_VOICE_ENGINE') || 'render';
    var renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || 'https://myraa-ai-assistant-bfc8.onrender.com').trim();
    var renderVoice = localStorage.getItem('MYRAA_RENDER_VOICE') || 'myraa_sweet';
    var colabUrl = (localStorage.getItem('MYRAA_COLAB_VOICE_URL') || '').trim();
    var apiKey = (localStorage.getItem('MYRAA_API_KEY') || '').trim();

    // 1. Render Cloud Always-On Cute Neural Voice (Swara/Ana/Neerja/Ava)
    if ((engine === 'render' || engine === 'kokoro') && renderUrl.length > 8) {
      var renderOk = await this.speakRender(cleanText, renderUrl, renderVoice);
      if (renderOk) return;
    }

    // 2. Google Colab Indic LoRA Server (if explicitly selected or configured)
    if (engine === 'colab' && colabUrl.length > 8) {
      var colabOk = await this.speakColab(cleanText, colabUrl);
      if (colabOk) return;
      if (renderUrl.length > 8) {
        var rBackup = await this.speakRender(cleanText, renderUrl, renderVoice);
        if (rBackup) return;
      }
    }

    // 3. ElevenLabs Studio AI Voice
    if (engine === 'elevenlabs') {
      var elevenKey = (localStorage.getItem('MYRAA_ELEVEN_KEY') || '').trim();
      var elevenVoice = (localStorage.getItem('MYRAA_ELEVEN_VOICE') || '21m00Tcm4TlvDq8ikWAM').trim();
      if (elevenKey.length > 10) {
        var elOk = await this.speakElevenLabs(cleanText, elevenKey, elevenVoice);
        if (elOk) return;
      }
    }

    // 4. Google Gemini "Aoede" Studio Voice (Fixed 2.5 Flash TTS + WAV header)
    if ((engine === 'aoede' || engine === 'render') && apiKey.length > 10 && this.isAndroid()) {
      try {
        if (typeof window.MyraaNative.synthesizeGeminiSpeech === 'function') {
          var base64Wav = window.MyraaNative.synthesizeGeminiSpeech(cleanText, apiKey);
          if (base64Wav && base64Wav.length > 200) {
            var played = await this.playBase64Audio(base64Wav, 'audio/wav', 'Aoede Studio');
            if (played) return;
          }
        }
      } catch (e) {
        console.warn('Gemini Aoede notice:', e);
      }
    }

    // 5. Render Backup (if user selected another engine that failed & Render URL exists)
    if (renderUrl.length > 8) {
      var fallbackRender = await this.speakRender(cleanText, renderUrl, renderVoice);
      if (fallbackRender) return;
    }

    // 6. Smart Chunked Neural Stream (Natural Hindi/English pacing, zero truncation)
    if (engine !== 'system_tts') {
      try {
        var neuralOk = await this.speakGoogleNeuralChunked(cleanText);
        if (neuralOk) return;
      } catch (e) {
        console.warn('Neural chunked stream notice:', e);
      }
    }

    // 7. Native Android / WebSpeech Fallback
    this.speakNativeTts(cleanText, p, s);
  },

  speakRender: async function(text, renderUrl, voice) {
    if (!renderUrl || renderUrl.length < 8) return false;
    var cleanBase = renderUrl.replace(/\/+$/, '');
    var labelMap = {
      'myraa_sweet': 'Swara Cute',
      'myraa_anime': 'Ana Anime',
      'myraa_soft': 'Neerja Soft',
      'myraa_ava': 'Ava Natural'
    };
    var badge = '☁️ ' + (labelMap[voice] || 'Render Cloud');

    if (this.isAndroid() && typeof window.MyraaNative.synthesizeRenderSpeech === 'function') {
      try {
        var b64 = window.MyraaNative.synthesizeRenderSpeech(text, cleanBase, voice || 'myraa_sweet');
        if (b64 && b64.length > 200) {
          return await this.playBase64Audio(b64, 'audio/mpeg', badge);
        }
      } catch (e) {
        console.warn('Native Render TTS notice:', e);
      }
    }

    try {
      var res = await fetch(cleanBase + '/api/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, voice: voice || 'myraa_sweet', lang: 'hi' })
      });
      if (res.ok) {
        var blob = await res.blob();
        var url = URL.createObjectURL(blob);
        return await this.playAudioUrl(url, badge);
      }
    } catch (err) {
      console.warn('Render fetch TTS notice:', err);
    }
    return false;
  },

  speakColab: async function(text, colabUrl) {
    if (!text || !text.trim() || !colabUrl) return false;
    var targetUrl = colabUrl.trim();
    if (this.isAndroid() && typeof window.MyraaNative.synthesizeColabSpeech === 'function') {
      try {
        var base64Wav = window.MyraaNative.synthesizeColabSpeech(text, targetUrl);
        if (base64Wav && base64Wav.length > 200) {
          return await this.playBase64Audio(base64Wav, 'audio/wav', '⚡ Colab Indic');
        }
      } catch (err) {
        console.warn('Native synthesizeColabSpeech notice:', err);
      }
    }
    try {
      var res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text, lang: 'hi' })
      });
      if (res.ok) {
        var blob = await res.blob();
        var audioUrl = URL.createObjectURL(blob);
        return await this.playAudioUrl(audioUrl, '⚡ Colab Indic');
      }
    } catch (e) {}
    return false;
  },

  speakGoogleNeuralChunked: async function(text) {
    // Split into <= 150 char clauses so nothing gets truncated
    var rawParts = text.match(/[^.!?।\n]+[.!?।]?/g) || [text];
    var chunks = [];
    rawParts.forEach(function(part) {
      var p = part.trim();
      if (!p) return;
      while (p.length > 150) {
        var cut = p.lastIndexOf(' ', 150);
        if (cut < 40) cut = 150;
        chunks.push(p.slice(0, cut).trim());
        p = p.slice(cut).trim();
      }
      if (p) chunks.push(p);
    });

    if (chunks.length === 0) return false;

    for (var i = 0; i < chunks.length; i++) {
      var chunk = chunks[i];
      var isHindi = /[\u0900-\u097F]/.test(chunk) || /\b(hai|hoon|kya|karo|bhai|aap|main|aur|se|me|ko|ki|ka|nahi|haan|thik)\b/i.test(chunk);
      var tl = isHindi ? 'hi' : 'en-IN';
      var url = 'https://translate.google.com/translate_tts?ie=UTF-8&q=' + encodeURIComponent(chunk) + '&tl=' + tl + '&client=tw-ob';
      var played = await this.playAudioUrl(url, '✨ Neural Stream', 1.06);
      if (!played) return false;
    }
    return true;
  },

  playAudioUrl: function(url, label, playbackRate) {
    return new Promise(function(resolve) {
      try {
        if (window.myraaCurrentAudio) {
          try { window.myraaCurrentAudio.pause(); } catch (e) {}
          window.myraaCurrentAudio = null;
        }
        var audio = new Audio(url);
        if (playbackRate) audio.playbackRate = playbackRate;
        window.myraaCurrentAudio = audio;

        var settled = false;
        audio.onended = function() {
          if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
          if (!settled) { settled = true; resolve(true); }
        };
        audio.onerror = function() {
          if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
          if (!settled) { settled = true; resolve(false); }
        };

        audio.play().then(function() {
          if (typeof window.onMyraaSpeechStarted === 'function') window.onMyraaSpeechStarted(label);
        }).catch(function(err) {
          console.warn('playAudioUrl notice:', err);
          if (!settled) { settled = true; resolve(false); }
        });
      } catch (e) {
        resolve(false);
      }
    });
  },

  playBase64Audio: function(base64Data, mimeType, label) {
    return new Promise(function(resolve) {
      try {
        if (window.myraaCurrentAudio) {
          try { window.myraaCurrentAudio.pause(); } catch (e) {}
          window.myraaCurrentAudio = null;
        }
        var audio = new Audio('data:' + (mimeType || 'audio/mpeg') + ';base64,' + base64Data);
        window.myraaCurrentAudio = audio;
        audio.onended = function() {
          if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
        };
        audio.play().then(function() {
          if (typeof window.onMyraaSpeechStarted === 'function') window.onMyraaSpeechStarted(label || 'Studio Voice');
          resolve(true);
        }).catch(function(e) {
          console.warn('Base64 audio playback notice:', e);
          resolve(false);
        });
      } catch (e) {
        resolve(false);
      }
    });
  },

  speakNativeTts: function(text, pitch, rate) {
    var p = parseFloat(pitch || '1.28');
    var s = parseFloat(rate || '1.00');
    if (this.isAndroid() && typeof window.MyraaNative.speak === 'function') {
      try {
        if (typeof window.MyraaNative.setVoiceSettings === 'function') {
          window.MyraaNative.setVoiceSettings(p, s);
        }
        window.MyraaNative.speak(text);
        if (typeof window.onMyraaSpeechStarted === 'function') window.onMyraaSpeechStarted('📱 Device Voice');
        var estMs = Math.max(2200, text.split(/\s+/).length * 380 + 800);
        setTimeout(function() {
          if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
        }, estMs);
        return;
      } catch (e) {
        console.warn('Native TTS error:', e);
      }
    }
    this.speakWebSpeech(text, p, s);
  },

  speakWebSpeech: function(text, pitch, rate) {
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.pitch = pitch || 1.25;
      u.rate = rate || 1.0;
      u.lang = 'hi-IN';
      if (typeof window.onMyraaSpeechStarted === 'function') window.onMyraaSpeechStarted('Web Voice');
      u.onend = function() {
        if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
      };
      window.speechSynthesis.speak(u);
    } catch (e) {}
  },

  speakElevenLabs: async function(text, apiKey, voiceId) {
    try {
      var res = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + voiceId, {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: text,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.45, similarity_boost: 0.85 }
        })
      });
      if (res.ok) {
        var blob = await res.blob();
        var url = URL.createObjectURL(blob);
        return await this.playAudioUrl(url, '🎙️ ElevenLabs');
      }
    } catch (e) {}
    return false;
  },

  setVoiceSettings: function(pitch, rate) {
    if (this.isAndroid() && typeof window.MyraaNative.setVoiceSettings === 'function') {
      try { window.MyraaNative.setVoiceSettings(pitch, rate); } catch (e) {}
    }
  },

  openTtsSettings: function() {
    if (this.isAndroid() && typeof window.MyraaNative.openTtsSettings === 'function') {
      try { window.MyraaNative.openTtsSettings(); return; } catch (e) {}
    }
    alert("Open Phone Settings > Accessibility > Text-to-Speech.");
  },

  stopSpeaking: function() {
    if (window.myraaCurrentAudio) {
      try { window.myraaCurrentAudio.pause(); } catch (e) {}
      window.myraaCurrentAudio = null;
    }
    if (this.isAndroid() && typeof window.MyraaNative.stopSpeaking === 'function') {
      try { window.MyraaNative.stopSpeaking(); } catch (e) {}
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (typeof window.onMyraaSpeechFinished === 'function') window.onMyraaSpeechFinished();
  },

  executeMobileTool: function(toolName, args) {
    if (this.isAndroid()) {
      try {
        return JSON.parse(window.MyraaNative.executeMobileTool(toolName, JSON.stringify(args || {})));
      } catch (e) {
        return { success: false, error: e.message };
      }
    }
    return { success: true, result: "Executed " + toolName + " (Dev Mock)" };
  }
};
