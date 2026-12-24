/**
 * MYRAA Mobile Core Controller (V2.1 — Clean, Simple & Mobile-Fit)
 */
(function() {
  const DEFAULT_RENDER_URL = 'https://myraa-ai-assistant-bfc8.onrender.com';

  // Core UI
  const btnMicCall = document.getElementById('btnMicCall');
  const micIconOff = document.getElementById('micIconOff');
  const micIconOn = document.getElementById('micIconOn');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const speakingBadge = document.getElementById('speakingBadge');
  const subtitleText = document.getElementById('subtitleText');
  const subtitleVoiceTag = document.getElementById('subtitleVoiceTag');
  const liveLatency = document.getElementById('liveLatency');
  const btnReplayVoice = document.getElementById('btnReplayVoice');
  const btnQuickVoiceCycle = document.getElementById('btnQuickVoiceCycle');
  const canvas = document.getElementById('visualizerCanvas');

  // Header & Sheet Triggers
  const btnAccessPill = document.getElementById('btnAccessPill');
  const cloudDot = document.getElementById('cloudDot');
  const accessLabel = document.getElementById('accessLabel');
  const btnOverlayToggle = document.getElementById('btnOverlayToggle');
  const btnSettings = document.getElementById('btnSettings');
  const btnOpenSkydiveSheet = document.getElementById('btnOpenSkydiveSheet');
  const btnOpenToolsSheet = document.getElementById('btnOpenToolsSheet');

  // Chat Input
  const inputUserCommand = document.getElementById('inputUserCommand');
  const btnSendCommand = document.getElementById('btnSendCommand');

  // Avatars
  const vIdle = document.getElementById('videoIdle');
  const vThinking = document.getElementById('videoThinking');
  const vTalking = document.getElementById('videoTalking');

  // Modals
  const modalSkydive = document.getElementById('modalSkydive');
  const modalTools = document.getElementById('modalTools');
  const modalPermissions = document.getElementById('modalPermissions');
  const modalSettings = document.getElementById('modalSettings');
  const modalServer = document.getElementById('modalServer');
  const modalMemories = document.getElementById('modalMemories');

  // Skydive Controls
  const inputSkydiveGoal = document.getElementById('inputSkydiveGoal');
  const btnStartSkydive = document.getElementById('btnStartSkydive');
  const skydiveLogLine = document.getElementById('skydiveLogLine');

  // Tools / Permissions / Server / Memories Controls
  const btnOpenMemories = document.getElementById('btnOpenMemories');
  const btnServerStatus = document.getElementById('btnServerStatus');
  const btnGrantAccess = document.getElementById('btnGrantAccess');
  const btnGrantOverlay = document.getElementById('btnGrantOverlay');
  const permAccessStatusText = document.getElementById('permAccessStatusText');
  const permOverlayStatusText = document.getElementById('permOverlayStatusText');
  const serverLocalUrl = document.getElementById('serverLocalUrl');
  const serverWifiUrl = document.getElementById('serverWifiUrl');
  const btnCopyLocalUrl = document.getElementById('btnCopyLocalUrl');
  const btnCopyWifiUrl = document.getElementById('btnCopyWifiUrl');
  const memoriesList = document.getElementById('memoriesList');
  const inputNewMemory = document.getElementById('inputNewMemory');
  const btnAddMemory = document.getElementById('btnAddMemory');

  // Settings Controls
  const voiceOptions = document.querySelectorAll('.voice-option');
  const btnTestVoice = document.getElementById('btnTestVoice');
  const inputApiKey = document.getElementById('inputApiKey');
  const btnTestKey = document.getElementById('btnTestKey');
  const btnSaveKey = document.getElementById('btnSaveKey');
  const testResultBox = document.getElementById('testResultBox');
  const inputRenderUrl = document.getElementById('inputRenderUrl');
  const btnTestRender = document.getElementById('btnTestRender');
  const btnSaveRender = document.getElementById('btnSaveRender');
  const renderResultBox = document.getElementById('renderResultBox');
  const selectVoiceEngine = document.getElementById('selectVoiceEngine');
  const colabConfig = document.getElementById('colabConfig');
  const inputColabUrl = document.getElementById('inputColabUrl');
  const btnOpenPermsFromSettings = document.getElementById('btnOpenPermsFromSettings');

  // State
  let isListening = false;
  let audioContext = null;
  let analyser = null;
  let currentAvatarState = 'idle';
  let torchState = false;
  let speechRecognition = null;
  let conversationHistory = [];
  let speechResetTimer = null;
  let isSkydiveRunning = false;

  const VOICE_CATALOG = [
    { id: 'myraa_sweet', label: '💖 Swara Cute' },
    { id: 'myraa_anime', label: '🌸 Ana Anime' },
    { id: 'myraa_soft', label: '🍃 Neerja Soft' },
    { id: 'myraa_ava', label: '💎 Ava Natural' }
  ];

  // Modal Close Helpers
  document.querySelectorAll('.close-sheet-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close');
      const m = document.getElementById(id);
      if (m) m.classList.add('hidden');
    });
  });
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.add('hidden');
    });
  });

  // Speech Callbacks
  window.onMyraaSpeechStarted = function(label) {
    setAvatarState('talking');
    statusText.textContent = 'MYRAA Bol Rahi Hai...';
    if (subtitleVoiceTag && label) subtitleVoiceTag.textContent = label;
    if (speechResetTimer) clearTimeout(speechResetTimer);
    speechResetTimer = setTimeout(() => {
      if (currentAvatarState === 'talking') {
        setAvatarState('idle');
        statusText.textContent = 'Tap Mic to Talk';
      }
    }, 18000);
  };

  window.onMyraaSpeechFinished = function() {
    if (speechResetTimer) clearTimeout(speechResetTimer);
    setAvatarState('idle');
    if (!isListening) statusText.textContent = 'Tap Mic to Talk';
    liveLatency.textContent = 'Ready';
  };

  // Native SpeechRecognizer Callbacks
  window.onNativeSpeechState = function(state) {
    if (state === 'listening') {
      statusText.textContent = 'Sun rahi hoon...';
      statusDot.classList.add('connected');
    } else if (state === 'processing') {
      statusText.textContent = 'Samajh rahi hoon...';
    }
  };
  window.onNativeSpeechPartial = function(partial) {
    if (partial) subtitleText.textContent = `Piyu: "${partial}..."`;
  };
  window.onNativeSpeechResult = function(finalText) {
    stopListeningMode();
    if (finalText && finalText.trim()) handleUserQuery(finalText.trim());
  };
  window.onNativeSpeechError = function() {
    stopListeningMode();
  };

  // Visualizer Ring
  const ctx = canvas.getContext('2d');
  function resizeCanvas() {
    if (!canvas.parentElement) return;
    canvas.width = canvas.parentElement.clientWidth;
    canvas.height = canvas.parentElement.clientHeight;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  let phase = 0;
  function drawVisualizer() {
    requestAnimationFrame(drawVisualizer);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const baseR = Math.min(canvas.width, canvas.height) * 0.36;

    if (analyser && isListening) {
      const data = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(data);
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < data.length; i += 3) {
        const a = (i / data.length) * Math.PI * 2;
        const r = baseR + (data[i] / 255) * 30;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    } else if (currentAvatarState === 'talking') {
      phase += 0.12;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(236, 72, 153, 0.65)';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        const r = baseR + Math.abs(Math.sin(i * 0.5 + phase) * 11);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }
  drawVisualizer();

  function setAvatarState(state) {
    if (currentAvatarState === state) return;
    currentAvatarState = state;
    [vIdle, vThinking, vTalking].forEach(v => { v.classList.remove('active'); v.pause(); });
    const target = state === 'thinking' ? vThinking : (state === 'talking' ? vTalking : vIdle);
    target.classList.add('active');
    target.play().catch(() => {});
    speakingBadge.classList.toggle('hidden', state !== 'talking');
  }

  // Status Poller (Cloud + Accessibility + Overlay)
  function updateServiceStatus() {
    if (typeof MobileBridge === 'undefined') return;
    const accessOk = MobileBridge.isAccessibilityActive();
    const overlayOk = MobileBridge.isOverlayActive();
    const bubbleRunning = MobileBridge.isOverlayServiceRunning();

    if (accessOk) {
      cloudDot.classList.add('online');
      accessLabel.textContent = 'Ready';
    } else {
      cloudDot.classList.remove('online');
      accessLabel.textContent = 'Setup';
    }
    btnOverlayToggle.classList.toggle('active', bubbleRunning);

    if (permAccessStatusText) {
      permAccessStatusText.textContent = accessOk ? '✅ Active — Touch control ready' : '⚠️ Disabled — Tap Enable to turn ON';
    }
    if (permOverlayStatusText) {
      permOverlayStatusText.textContent = overlayOk ? '✅ Granted — Floating Orb ready' : '⚠️ Disabled — Tap Enable to allow overlay';
    }
  }
  setInterval(updateServiceStatus, 2500);
  updateServiceStatus();

  // Render Keep-Alive Heartbeat
  async function pingRenderCloud() {
    const url = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    if (url.length > 8) {
      await MobileBridge.callHttpJson(`${url}/ping`, 'GET');
    }
  }
  pingRenderCloud();
  setInterval(pingRenderCloud, 240000);

  // Voice Recognition Setup
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SpeechRec) {
    speechRecognition = new SpeechRec();
    speechRecognition.continuous = false;
    speechRecognition.interimResults = false;
    speechRecognition.lang = 'hi-IN';
    speechRecognition.onresult = (e) => {
      if (e.results && e.results[0]) handleUserQuery(e.results[0][0].transcript);
    };
    speechRecognition.onerror = () => stopListeningMode();
    speechRecognition.onend = () => { if (isListening) stopListeningMode(); };
  }

  btnMicCall.addEventListener('click', async () => {
    if (isListening) stopListeningMode();
    else await startListeningMode();
  });

  async function startListeningMode() {
    MobileBridge.stopSpeaking();
    MobileBridge.vibrate(40);
    isListening = true;
    statusText.textContent = 'Sun rahi hoon...';
    statusDot.classList.add('connected');
    btnMicCall.classList.add('active');
    micIconOff.classList.add('hidden');
    micIconOn.classList.remove('hidden');

    const nativeStarted = MobileBridge.startNativeListening('hi-IN');
    if (!nativeStarted) {
      try {
        if (!audioContext) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          audioContext = new (window.AudioContext || window.webkitAudioContext)();
          const src = audioContext.createMediaStreamSource(stream);
          analyser = audioContext.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
        }
        if (speechRecognition) speechRecognition.start();
      } catch (e) {
        stopListeningMode();
      }
    }
  }

  function stopListeningMode() {
    isListening = false;
    btnMicCall.classList.remove('active');
    micIconOff.classList.remove('hidden');
    micIconOn.classList.add('hidden');
    statusDot.classList.remove('connected');
    if (currentAvatarState !== 'talking') statusText.textContent = 'Tap Mic to Talk';
    MobileBridge.stopNativeListening();
    if (speechRecognition) { try { speechRecognition.stop(); } catch (e) {} }
  }

  // Chat Send
  function sendTypedQuery() {
    const q = inputUserCommand.value.trim();
    if (!q) return;
    inputUserCommand.value = '';
    handleUserQuery(q);
  }
  btnSendCommand.addEventListener('click', sendTypedQuery);
  inputUserCommand.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') sendTypedQuery();
  });

  function speakAndDisplay(text) {
    subtitleText.textContent = text;
    setAvatarState('talking');
    statusText.textContent = 'MYRAA Bol Rahi Hai...';
    MobileBridge.speak(text);
  }

  btnReplayVoice.addEventListener('click', () => {
    const txt = subtitleText.textContent.replace(/^["']|["']$/g, '').trim();
    if (txt) MobileBridge.speak(txt);
  });

  // 1-Tap Voice Cycle Chip in Reply Card
  function applyVoiceSelection(voiceId) {
    localStorage.setItem('MYRAA_VOICE_ENGINE', 'render');
    localStorage.setItem('MYRAA_RENDER_VOICE', voiceId);
    const meta = VOICE_CATALOG.find(v => v.id === voiceId) || VOICE_CATALOG[0];
    subtitleVoiceTag.textContent = meta.label;
    voiceOptions.forEach(opt => opt.classList.toggle('active', opt.getAttribute('data-voice') === voiceId));
    if (selectVoiceEngine) selectVoiceEngine.value = 'render';
  }
  applyVoiceSelection(localStorage.getItem('MYRAA_RENDER_VOICE') || 'myraa_sweet');

  btnQuickVoiceCycle.addEventListener('click', () => {
    const cur = localStorage.getItem('MYRAA_RENDER_VOICE') || 'myraa_sweet';
    const idx = VOICE_CATALOG.findIndex(v => v.id === cur);
    const next = VOICE_CATALOG[(idx + 1) % VOICE_CATALOG.length];
    applyVoiceSelection(next.id);
    speakAndDisplay(`Namaste Piyu! Ab main ${next.label.replace(/^[^ ]+ /, '')} aawaz me bol rahi hoon.`);
  });

  // Query Router
  async function handleUserQuery(query) {
    stopListeningMode();
    MobileBridge.vibrate(25);
    subtitleText.textContent = `Piyu: "${query}"`;
    setAvatarState('thinking');
    statusText.textContent = 'Soch rahi hoon...';
    liveLatency.textContent = 'Thinking...';

    const q = query.toLowerCase();
    if (q.startsWith('skydive ') || q.startsWith('dive ') || (q.includes('youtube') && (q.includes('search') || q.includes('bajao') || q.includes('play')))) {
      await runSkydiveMission(query);
      return;
    }

    if (executeQuickActionOrText(query)) return;

    const apiKey = (localStorage.getItem('MYRAA_API_KEY') || '').trim();
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');

    if (apiKey.length > 10) {
      await callGeminiApi(query, apiKey);
    } else if (renderUrl.length > 8) {
      await callRenderCloudChat(query, renderUrl);
    } else {
      speakAndDisplay("Piyu, smart baatein karne ke liye Settings me Gemini API Key save karein!");
    }
  }

  async function callRenderCloudChat(query, renderUrl) {
    const t0 = Date.now();
    const res = await MobileBridge.callHttpJson(`${renderUrl}/api/chat`, 'POST', {
      query: query,
      history: conversationHistory.slice(-8)
    });
    liveLatency.textContent = `${Date.now() - t0}ms`;
    if (res && res.ok && res.json && res.json.candidates && res.json.candidates[0]) {
      const parts = res.json.candidates[0].content.parts || [];
      const text = parts.map(p => p.text || '').join(' ').trim();
      conversationHistory.push({ role: 'user', parts: [{ text: query }] });
      conversationHistory.push(res.json.candidates[0].content);
      speakAndDisplay(text || "Main samajh gayi Piyu!");
    } else {
      speakAndDisplay("Settings me apna Google Gemini API Key save karein taaki main reply de sakoon!");
    }
  }

  function executeQuickActionOrText(text) {
    const q = text.toLowerCase();
    if (q === 'youtube' || q === 'youtube kholo' || q === 'open youtube') {
      speakAndDisplay("YouTube open kar rahi hoon, Piyu!");
      setTimeout(() => MobileBridge.openApp('com.google.android.youtube'), 450);
      return true;
    }
    if (q.includes('whatsapp') && (q.includes('bhejo') || q.includes('send') || q.includes('msg') || q.includes('message'))) {
      let target = "", message = "";
      if (text.includes(':')) {
        const parts = text.split(':');
        message = parts.slice(1).join(':').trim();
        target = parts[0].replace(/whatsapp|message|bhejo|send|ko|par|msg/gi, '').trim();
      } else {
        const numMatch = text.match(/(\+?\d{10,13})/);
        if (numMatch) target = numMatch[1];
        message = text.replace(/whatsapp|message|bhejo|send|ko|par|msg/gi, '').replace(target, '').trim();
      }
      speakAndDisplay("WhatsApp message ready kar rahi hoon!");
      setTimeout(() => MobileBridge.sendWhatsApp(target, message || "Hello!"), 450);
      return true;
    }
    if (q === 'whatsapp' || q === 'whatsapp kholo' || q === 'open whatsapp') {
      speakAndDisplay("WhatsApp open kar rahi hoon!");
      setTimeout(() => MobileBridge.openApp('com.whatsapp'), 450);
      return true;
    }
    if (q.includes('torch') || q.includes('flashlight')) {
      const turnOn = !(q.includes('off') || q.includes('band'));
      torchState = turnOn;
      MobileBridge.setFlashlight(turnOn);
      speakAndDisplay(turnOn ? "Flashlight ON!" : "Flashlight OFF!");
      return true;
    }
    if (q.includes('battery')) {
      const b = MobileBridge.getBattery();
      if (b && b.success) { speakAndDisplay(`Battery ${b.level}% hai${b.isCharging ? ' (Charging)' : ''}.`); return true; }
    }
    if (q.includes('location')) {
      const loc = MobileBridge.getLocation();
      if (loc && loc.success) { speakAndDisplay(`Location: ${loc.latitude.toFixed(3)}, ${loc.longitude.toFixed(3)}`); return true; }
    }
    if (q === 'home' || q.includes('home screen')) {
      MobileBridge.pressHome();
      return true;
    }
    if (q === 'back') {
      MobileBridge.pressBack();
      return true;
    }
    if (q.includes('scroll down')) { MobileBridge.scrollDirection('down'); return true; }
    if (q.includes('scroll up')) { MobileBridge.scrollDirection('up'); return true; }
    if (q.includes('screenshot')) { MobileBridge.takeScreenshot(); speakAndDisplay("Screenshot le liya!"); return true; }
    if (q.includes('lock screen')) { MobileBridge.lockScreen(); return true; }
    if (q.includes('read screen')) {
      speakAndDisplay(`Screen par hai: ${MobileBridge.dumpScreenText().substring(0, 110)}`);
      return true;
    }
    return false;
  }

  // Unified Action Buttons (Main Row + Tools Modal)
  function runToolAction(action) {
    MobileBridge.vibrate(25);
    modalTools.classList.add('hidden');
    switch (action) {
      case 'open_youtube': speakAndDisplay("YouTube open kar rahi hoon!"); setTimeout(() => MobileBridge.openApp('com.google.android.youtube'), 450); break;
      case 'open_whatsapp': speakAndDisplay("WhatsApp open kar rahi hoon!"); setTimeout(() => MobileBridge.openApp('com.whatsapp'), 450); break;
      case 'mobile_torch':
        torchState = !torchState;
        MobileBridge.setFlashlight(torchState);
        speakAndDisplay(torchState ? "Flashlight ON kar di!" : "Flashlight OFF kar di!");
        break;
      case 'mobile_battery': {
        const b = MobileBridge.getBattery();
        if (b.success) speakAndDisplay(`Battery ${b.level}% hai${b.isCharging ? ' aur charge ho rahi hai' : ''}.`);
        break;
      }
      case 'mobile_location': {
        const loc = MobileBridge.getLocation();
        speakAndDisplay(loc.success ? `GPS: ${loc.latitude.toFixed(3)}, ${loc.longitude.toFixed(3)}` : "GPS on karein.");
        break;
      }
      case 'mobile_read':
        speakAndDisplay(`Screen scan: ${MobileBridge.dumpScreenText().substring(0, 120)}`);
        break;
      case 'mobile_screenshot':
        speakAndDisplay("Screenshot capture!");
        setTimeout(() => MobileBridge.takeScreenshot(), 450);
        break;
      case 'mobile_lock':
        speakAndDisplay("Screen lock!");
        setTimeout(() => MobileBridge.lockScreen(), 400);
        break;
    }
  }
  document.querySelectorAll('[data-action]').forEach(el => {
    el.addEventListener('click', () => runToolAction(el.getAttribute('data-action')));
  });

  // Skydive Auto-Pilot
  async function runSkydiveMission(goal) {
    if (isSkydiveRunning) return;
    if (!MobileBridge.isAccessibilityActive()) {
      speakAndDisplay("Auto-Pilot ke liye pehle Accessibility Touch ON karein!");
      modalSkydive.classList.add('hidden');
      modalPermissions.classList.remove('hidden');
      return;
    }

    const apiKey = (localStorage.getItem('MYRAA_API_KEY') || '').trim();
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    isSkydiveRunning = true;
    const screenInfo = MobileBridge.getScreenInfo();
    const history = [];
    if (skydiveLogLine) skydiveLogLine.textContent = `🪂 Starting: ${goal}`;
    speakAndDisplay(`Skydive Auto-Pilot shuru! "${goal}" kar rahi hoon.`);

    try {
      for (let step = 1; step <= 5; step++) {
        const tree = MobileBridge.dumpInteractiveTree();
        if (skydiveLogLine) skydiveLogLine.textContent = `Step ${step}/5: Screen check (${tree.length} items)...`;

        let plan = null;
        if (renderUrl.length > 8) {
          const r = await MobileBridge.callHttpJson(`${renderUrl}/api/skydive/plan`, 'POST', {
            goal, screenTree: tree, screenWidth: screenInfo.width || 1080,
            screenHeight: screenInfo.height || 2400, step, history, apiKey
          });
          if (r && r.ok && r.json && r.json.plan) plan = r.json.plan;
        }
        if (!plan && apiKey.length > 10) {
          const prompt = `Android Skydive Pilot. Goal: ${goal}. Step ${step}. UI: ${JSON.stringify(tree).slice(0, 8000)}. Return JSON: {"action":"tap|click_text|type_text|swipe|open_app|back|home|done","x":500,"y":1000,"text":"","app":"","direction":"down","speech":"","reason":""}`;
          const d = MobileBridge.callGeminiNative('gemini-2.5-flash', apiKey, {
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
          });
          if (d && d.candidates && d.candidates[0]) {
            try { plan = JSON.parse(d.candidates[0].content.parts[0].text); } catch (e) {}
          }
        }
        if (!plan) break;

        history.push({ step, action: plan.action });
        if (skydiveLogLine) skydiveLogLine.textContent = `Step ${step}: ${plan.action} — ${plan.reason || ''}`;
        if (plan.action === 'done') {
          speakAndDisplay(plan.speech || "Kaam poora ho gaya Piyu!");
          break;
        } else if (plan.action === 'open_app' && plan.app) MobileBridge.openApp(plan.app);
        else if (plan.action === 'tap' && plan.x && plan.y) MobileBridge.tap(plan.x, plan.y);
        else if (plan.action === 'click_text' && plan.text) MobileBridge.clickByText(plan.text);
        else if (plan.action === 'type_text' && plan.text) {
          MobileBridge.typeText(plan.text);
          await new Promise(r => setTimeout(r, 350));
          MobileBridge.submitInput();
        }
        else if (plan.action === 'swipe') MobileBridge.scrollDirection(plan.direction || 'down');
        else if (plan.action === 'back') MobileBridge.pressBack();
        else if (plan.action === 'home') MobileBridge.pressHome();

        await new Promise(r => setTimeout(r, 1500));
      }
    } finally {
      isSkydiveRunning = false;
    }
  }

  btnStartSkydive.addEventListener('click', () => {
    const g = inputSkydiveGoal.value.trim();
    if (g) {
      modalSkydive.classList.add('hidden');
      runSkydiveMission(g);
    }
  });

  document.querySelectorAll('[data-touch]').forEach(btn => {
    btn.addEventListener('click', () => {
      const t = btn.getAttribute('data-touch');
      MobileBridge.vibrate(25);
      if (t === 'scroll_up') MobileBridge.scrollDirection('up');
      else if (t === 'scroll_down') MobileBridge.scrollDirection('down');
      else if (t === 'back') MobileBridge.pressBack();
      else if (t === 'home') MobileBridge.pressHome();
      else if (t === 'read') speakAndDisplay(`Screen: ${MobileBridge.dumpScreenText().substring(0, 110)}`);
      else if (t === 'hud') { MobileBridge.startFloatingBubble(); modalSkydive.classList.add('hidden'); }
    });
  });

  // Gemini Function Calling
  const geminiTools = [{
    functionDeclarations: [
      { name: "openApp", description: "Opens an Android app", parameters: { type: "OBJECT", properties: { appName: { type: "STRING" } }, required: ["appName"] } },
      { name: "sendWhatsAppMessage", description: "Sends WhatsApp message", parameters: { type: "OBJECT", properties: { contactOrNumber: { type: "STRING" }, message: { type: "STRING" } }, required: ["message"] } },
      { name: "setFlashlight", description: "Turns flashlight on/off", parameters: { type: "OBJECT", properties: { enable: { type: "BOOLEAN" } }, required: ["enable"] } },
      { name: "pressHome", description: "Go Home", parameters: { type: "OBJECT", properties: {} } },
      { name: "pressBack", description: "Go Back", parameters: { type: "OBJECT", properties: {} } },
      { name: "scrollScreen", description: "Scroll up/down", parameters: { type: "OBJECT", properties: { direction: { type: "STRING" } }, required: ["direction"] } },
      { name: "clickText", description: "Click text on screen", parameters: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] } },
      { name: "typeText", description: "Type text on screen", parameters: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] } },
      { name: "readScreenContent", description: "Read screen", parameters: { type: "OBJECT", properties: {} } },
      { name: "takeScreenshot", description: "Take screenshot", parameters: { type: "OBJECT", properties: {} } },
      { name: "getBatteryStatus", description: "Battery level", parameters: { type: "OBJECT", properties: {} } }
    ]
  }];

  async function callGeminiApi(query, apiKey) {
    const startTime = Date.now();
    try {
      conversationHistory.push({ role: "user", parts: [{ text: query }] });
      if (conversationHistory.length > 10) conversationHistory = conversationHistory.slice(-10);
      const payload = {
        systemInstruction: { parts: [{ text: "You are MYRAA, Piyush's (Piyu) warm, cute AI companion on Android. Reply concisely in sweet Hindi/Hinglish and call tools when asked to control the phone." }] },
        contents: conversationHistory,
        tools: geminiTools
      };
      let data = MobileBridge.callGeminiNative("gemini-2.5-flash", apiKey, payload);
      liveLatency.textContent = `${Date.now() - startTime}ms`;
      if (!data || data.error) {
        speakAndDisplay(`API notice: ${(data && data.error && data.error.message) || 'Check key'}`);
        return;
      }
      const candidate = data.candidates && data.candidates[0];
      if (!candidate || !candidate.content) {
        speakAndDisplay("Maaf kijiye Piyu, response nahi aa paya.");
        return;
      }
      let replySpeech = "";
      for (const part of (candidate.content.parts || [])) {
        if (part.functionCall) {
          const fn = part.functionCall;
          const a = fn.args || {};
          if (fn.name === "openApp") { MobileBridge.openApp(a.appName || "youtube"); replySpeech += `${a.appName} khol rahi hoon! `; }
          else if (fn.name === "sendWhatsAppMessage") { MobileBridge.sendWhatsApp(a.contactOrNumber || "", a.message || ""); replySpeech += "WhatsApp bhej rahi hoon! "; }
          else if (fn.name === "setFlashlight") { MobileBridge.setFlashlight(!!a.enable); replySpeech += a.enable ? "Torch ON! " : "Torch OFF! "; }
          else if (fn.name === "pressHome") { MobileBridge.pressHome(); replySpeech += "Home! "; }
          else if (fn.name === "pressBack") { MobileBridge.pressBack(); replySpeech += "Back! "; }
          else if (fn.name === "scrollScreen") { MobileBridge.scrollDirection(a.direction || "down"); replySpeech += "Scrolled! "; }
          else if (fn.name === "clickText") { MobileBridge.clickByText(a.text); replySpeech += "Clicked! "; }
          else if (fn.name === "typeText") { MobileBridge.typeText(a.text); replySpeech += "Typed! "; }
          else if (fn.name === "takeScreenshot") { MobileBridge.takeScreenshot(); replySpeech += "Screenshot! "; }
          else if (fn.name === "getBatteryStatus") { replySpeech += `Battery ${MobileBridge.getBattery().level}% hai. `; }
          else if (fn.name === "readScreenContent") { replySpeech += MobileBridge.dumpScreenText().substring(0, 110); }
        } else if (part.text) {
          replySpeech += (replySpeech ? " " : "") + part.text;
        }
      }
      conversationHistory.push(candidate.content);
      speakAndDisplay(replySpeech.trim() || "Ho gaya Piyu!");
    } catch (e) {
      executeQuickActionOrText(query);
    }
  }

  // Sheet Openers
  btnAccessPill.addEventListener('click', () => { updateServiceStatus(); modalPermissions.classList.remove('hidden'); });
  btnOpenSkydiveSheet.addEventListener('click', () => modalSkydive.classList.remove('hidden'));
  btnOpenToolsSheet.addEventListener('click', () => modalTools.classList.remove('hidden'));
  btnGrantAccess.addEventListener('click', () => MobileBridge.openAccessibilitySettings());
  btnGrantOverlay.addEventListener('click', () => MobileBridge.openOverlaySettings());
  btnOverlayToggle.addEventListener('click', () => {
    MobileBridge.vibrate(30);
    if (MobileBridge.isOverlayServiceRunning()) MobileBridge.stopFloatingBubble();
    else MobileBridge.startFloatingBubble();
    setTimeout(updateServiceStatus, 300);
  });
  btnOpenPermsFromSettings.addEventListener('click', () => {
    modalSettings.classList.add('hidden');
    updateServiceStatus();
    modalPermissions.classList.remove('hidden');
  });

  // Server :3002 & Memories
  btnServerStatus.addEventListener('click', () => {
    modalTools.classList.add('hidden');
    const s = MobileBridge.getServerInfo();
    if (s) { serverLocalUrl.textContent = s.localUrl; serverWifiUrl.textContent = s.wifiUrl; }
    modalServer.classList.remove('hidden');
  });
  btnCopyLocalUrl.addEventListener('click', () => navigator.clipboard.writeText(serverLocalUrl.textContent));
  btnCopyWifiUrl.addEventListener('click', () => navigator.clipboard.writeText(serverWifiUrl.textContent));

  btnOpenMemories.addEventListener('click', () => {
    modalTools.classList.add('hidden');
    modalMemories.classList.remove('hidden');
    loadMemories();
  });

  async function loadMemories() {
    let items = JSON.parse(localStorage.getItem('MYRAA_MEMORIES') || 'null') || [
      { title: "Piyush (Piyu)", detail: "Creator & Developer" }
    ];
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    const res = await MobileBridge.callHttpJson(`${renderUrl}/api/memories`, 'GET');
    if (res && res.ok && res.json && Array.isArray(res.json.memories)) {
      items = res.json.memories;
      localStorage.setItem('MYRAA_MEMORIES', JSON.stringify(items));
    }
    memoriesList.innerHTML = items.map(m => `<div class="perm-card"><div class="perm-info"><h4>${m.title}</h4><p>${m.detail}</p></div></div>`).join('');
  }

  btnAddMemory.addEventListener('click', async () => {
    const txt = inputNewMemory.value.trim();
    if (!txt) return;
    inputNewMemory.value = '';
    const list = JSON.parse(localStorage.getItem('MYRAA_MEMORIES') || '[]');
    const newMem = { title: 'Note', detail: txt };
    list.push(newMem);
    localStorage.setItem('MYRAA_MEMORIES', JSON.stringify(list));
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    await MobileBridge.callHttpJson(`${renderUrl}/api/memories`, 'POST', newMem);
    loadMemories();
  });

  // Settings Modal Wiring
  function loadSettings() {
    inputRenderUrl.value = localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL;
    inputApiKey.value = localStorage.getItem('MYRAA_API_KEY') || '';
    inputColabUrl.value = localStorage.getItem('MYRAA_COLAB_VOICE_URL') || '';
    const eng = localStorage.getItem('MYRAA_VOICE_ENGINE') || 'render';
    selectVoiceEngine.value = eng;
    colabConfig.style.display = eng === 'colab' ? 'block' : 'none';
    const v = localStorage.getItem('MYRAA_RENDER_VOICE') || 'myraa_sweet';
    voiceOptions.forEach(opt => opt.classList.toggle('active', opt.getAttribute('data-voice') === v));
  }
  loadSettings();

  btnSettings.addEventListener('click', () => {
    loadSettings();
    testResultBox.classList.add('hidden');
    renderResultBox.classList.add('hidden');
    modalSettings.classList.remove('hidden');
  });

  voiceOptions.forEach(opt => {
    opt.addEventListener('click', () => {
      const v = opt.getAttribute('data-voice');
      applyVoiceSelection(v);
      speakAndDisplay("Namaste Piyu! Yeh meri nayi cute voice hai, kaisi lag rahi hai?");
    });
  });

  btnTestVoice.addEventListener('click', () => {
    speakAndDisplay("Namaste Piyu! Main MYRAA hoon, ab meri aawaz bilkul soft aur cute hai!");
  });

  selectVoiceEngine.addEventListener('change', () => {
    localStorage.setItem('MYRAA_VOICE_ENGINE', selectVoiceEngine.value);
    colabConfig.style.display = selectVoiceEngine.value === 'colab' ? 'block' : 'none';
  });

  inputColabUrl.addEventListener('input', () => {
    localStorage.setItem('MYRAA_COLAB_VOICE_URL', inputColabUrl.value.trim());
  });

  btnSaveKey.addEventListener('click', () => {
    localStorage.setItem('MYRAA_API_KEY', inputApiKey.value.trim().replace(/^["']|["']$/g, ''));
    speakAndDisplay("API Key save ho gaya Piyu!");
  });

  btnTestKey.addEventListener('click', async () => {
    const key = inputApiKey.value.trim().replace(/^["']|["']$/g, '');
    if (!key) {
      testResultBox.className = 'result-box error';
      testResultBox.textContent = 'Pehle API Key paste karein.';
      testResultBox.classList.remove('hidden');
      return;
    }
    testResultBox.className = 'result-box';
    testResultBox.textContent = 'Testing Gemini API Key...';
    testResultBox.classList.remove('hidden');
    await new Promise(r => setTimeout(r, 50));
    const check = MobileBridge.testGeminiApiKey(key);
    if (check && check.ok) {
      localStorage.setItem('MYRAA_API_KEY', key);
      testResultBox.className = 'result-box success';
      testResultBox.textContent = `✅ Connected (${check.model || 'gemini-2.5-flash'} in ${check.latencyMs || 0}ms)`;
      speakAndDisplay("API Key verified ho gaya Piyu!");
    } else {
      testResultBox.className = 'result-box error';
      testResultBox.textContent = `❌ Failed: ${(check && check.error) || 'Invalid key'}`;
    }
  });

  btnSaveRender.addEventListener('click', () => {
    localStorage.setItem('MYRAA_RENDER_URL', inputRenderUrl.value.trim().replace(/\/+$/, '') || DEFAULT_RENDER_URL);
    speakAndDisplay("Render Server URL save ho gaya!");
  });

  btnTestRender.addEventListener('click', async () => {
    const url = inputRenderUrl.value.trim().replace(/\/+$/, '') || DEFAULT_RENDER_URL;
    renderResultBox.className = 'result-box';
    renderResultBox.textContent = 'Pinging Render Server...';
    renderResultBox.classList.remove('hidden');
    const res = await MobileBridge.callHttpJson(`${url}/health`, 'GET');
    if (res && res.ok) {
      localStorage.setItem('MYRAA_RENDER_URL', url);
      renderResultBox.className = 'result-box success';
      renderResultBox.textContent = `✅ Online! Uptime: ${(res.json && res.json.uptimeSeconds) || 0}s`;
      speakAndDisplay("Render server online hai Piyu!");
    } else {
      renderResultBox.className = 'result-box error';
      renderResultBox.textContent = `❌ Failed: ${res.error || res.status}`;
    }
  });
})();
