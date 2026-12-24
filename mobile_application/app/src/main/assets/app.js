/**
 * MYRAA Mobile Core Controller (V2.0)
 * - Always-On Render Cloud Backend (Cute Neural Voice, Skydive Planner, Cloud Chat & Memory Sync)
 * - Skydive Autonomous Screen Pilot + Accessibility Touch Automation
 * - Native Android SpeechRecognizer + Web Speech fallback
 * - Gemini 2.5 Flash Function Calling
 */
(function() {
  // Core DOM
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
  const canvas = document.getElementById('visualizerCanvas');

  // Header Pills
  const btnCloudStatus = document.getElementById('btnCloudStatus');
  const cloudIcon = document.getElementById('cloudIcon');
  const cloudLabel = document.getElementById('cloudLabel');
  const btnAccessibility = document.getElementById('btnAccessibility');
  const accessIcon = document.getElementById('accessIcon');
  const accessLabel = document.getElementById('accessLabel');
  const btnOverlayToggle = document.getElementById('btnOverlayToggle');
  const btnServerStatus = document.getElementById('btnServerStatus');
  const btnOpenMemories = document.getElementById('btnOpenMemories');
  const btnSettings = document.getElementById('btnSettings');

  // Command Bar
  const inputUserCommand = document.getElementById('inputUserCommand');
  const btnSendCommand = document.getElementById('btnSendCommand');

  // Video Avatars
  const vIdle = document.getElementById('videoIdle');
  const vThinking = document.getElementById('videoThinking');
  const vTalking = document.getElementById('videoTalking');

  // Deck Tabs & Skydive
  const deckTabs = document.querySelectorAll('.deck-tab');
  const inputSkydiveGoal = document.getElementById('inputSkydiveGoal');
  const btnStartSkydive = document.getElementById('btnStartSkydive');
  const skydiveLogLine = document.getElementById('skydiveLogLine');

  // Modals
  const modalPermissions = document.getElementById('modalPermissions');
  const btnClosePerms = document.getElementById('btnClosePerms');
  const btnGrantAccess = document.getElementById('btnGrantAccess');
  const btnGrantOverlay = document.getElementById('btnGrantOverlay');
  const modalServer = document.getElementById('modalServer');
  const btnCloseServer = document.getElementById('btnCloseServer');
  const serverLocalUrl = document.getElementById('serverLocalUrl');
  const serverWifiUrl = document.getElementById('serverWifiUrl');
  const btnCopyLocalUrl = document.getElementById('btnCopyLocalUrl');
  const btnCopyWifiUrl = document.getElementById('btnCopyWifiUrl');
  const modalSettings = document.getElementById('modalSettings');
  const btnCloseSettings = document.getElementById('btnCloseSettings');
  const modalMemories = document.getElementById('modalMemories');
  const btnCloseMemories = document.getElementById('btnCloseMemories');
  const memoriesList = document.getElementById('memoriesList');
  const inputNewMemory = document.getElementById('inputNewMemory');
  const btnAddMemory = document.getElementById('btnAddMemory');

  // Settings Inputs
  const inputRenderUrl = document.getElementById('inputRenderUrl');
  const btnTestRender = document.getElementById('btnTestRender');
  const btnSaveRender = document.getElementById('btnSaveRender');
  const renderResultBox = document.getElementById('renderResultBox');
  const inputApiKey = document.getElementById('inputApiKey');
  const btnTestKey = document.getElementById('btnTestKey');
  const btnSaveKey = document.getElementById('btnSaveKey');
  const testBtnSpinner = document.getElementById('testBtnSpinner');
  const testResultBox = document.getElementById('testResultBox');
  const selectVoiceEngine = document.getElementById('selectVoiceEngine');
  const selectRenderVoice = document.getElementById('selectRenderVoice');
  const renderVoiceConfig = document.getElementById('renderVoiceConfig');
  const colabConfig = document.getElementById('colabConfig');
  const inputColabUrl = document.getElementById('inputColabUrl');
  const elevenLabsConfig = document.getElementById('elevenLabsConfig');
  const inputElevenKey = document.getElementById('inputElevenKey');
  const inputElevenVoice = document.getElementById('inputElevenVoice');
  const btnSaveEleven = document.getElementById('btnSaveEleven');
  const rangePitch = document.getElementById('rangePitch');
  const rangeSpeed = document.getElementById('rangeSpeed');
  const labelPitch = document.getElementById('labelPitch');
  const labelSpeed = document.getElementById('labelSpeed');
  const btnTestVoice = document.getElementById('btnTestVoice');
  const btnOpenTtsSettings = document.getElementById('btnOpenTtsSettings');
  const btnOpenPermsFromSettings = document.getElementById('btnOpenPermsFromSettings');

  // State
  let isListening = false;
  let audioContext = null;
  let analyser = null;
  let micStream = null;
  let currentAvatarState = 'idle';
  let torchState = false;
  let speechRecognition = null;
  let conversationHistory = [];
  let speechResetTimer = null;
  let isSkydiveRunning = false;

  // Speech Bridge Callbacks from MobileBridge Audio Players
  window.onMyraaSpeechStarted = function(label) {
    setAvatarState('talking');
    statusText.textContent = `Speaking (${label || 'Cute Voice'})`;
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

  // Native Android SpeechRecognizer Callbacks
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
    if (finalText && finalText.trim()) {
      handleUserQuery(finalText.trim());
    }
  };
  window.onNativeSpeechError = function(errMsg) {
    console.warn('Native speech notice:', errMsg);
    stopListeningMode();
  };

  // Audio Visualizer Ring
  const ctx = canvas.getContext('2d');
  function resizeCanvas() {
    if (!canvas.parentElement) return;
    canvas.width = canvas.parentElement.clientWidth;
    canvas.height = canvas.parentElement.clientHeight;
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  let wavePhase = 0;
  function drawVisualizer() {
    requestAnimationFrame(drawVisualizer);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const baseR = Math.min(canvas.width, canvas.height) * 0.34;

    if (analyser && isListening) {
      const len = analyser.frequencyBinCount;
      const data = new Uint8Array(len);
      analyser.getByteFrequencyData(data);
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < len; i += 3) {
        const v = data[i] / 255;
        const a = (i / len) * Math.PI * 2;
        const r = baseR + v * 34;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    } else if (currentAvatarState === 'talking') {
      wavePhase += 0.12;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(236, 72, 153, 0.65)';
      ctx.lineWidth = 2.5;
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * Math.PI * 2;
        const amp = Math.sin(i * 0.6 + wavePhase) * 10 + Math.cos(i * 0.9 - wavePhase * 1.4) * 6;
        const r = baseR + Math.abs(amp);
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
    [vIdle, vThinking, vTalking].forEach(v => {
      v.classList.remove('active');
      v.pause();
    });
    const target = state === 'thinking' ? vThinking : (state === 'talking' ? vTalking : vIdle);
    target.classList.add('active');
    target.play().catch(() => {});
    speakingBadge.classList.toggle('hidden', state !== 'talking');
  }

  // Deck Tab Switching
  deckTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      deckTabs.forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.deck-panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      const targetId = tab.getAttribute('data-tab');
      const el = document.getElementById(
        targetId === 'skydive' ? 'tabSkydive' : (targetId === 'voice' ? 'tabVoice' : 'tabQuick')
      );
      if (el) el.classList.add('active');
    });
  });

  // Accessibility & Overlay Status Poller
  function updateServiceStatus() {
    if (typeof MobileBridge === 'undefined') return;
    const accessOk = MobileBridge.isAccessibilityActive();
    if (accessOk) {
      btnAccessibility.classList.remove('pill-warning');
      btnAccessibility.classList.add('pill-success');
      accessIcon.textContent = '⚡';
      accessLabel.textContent = 'Access ON';
    } else {
      btnAccessibility.classList.remove('pill-success');
      btnAccessibility.classList.add('pill-warning');
      accessIcon.textContent = '⚠️';
      accessLabel.textContent = 'Access';
    }
    const overlayRunning = MobileBridge.isOverlayServiceRunning();
    btnOverlayToggle.classList.toggle('pill-success', overlayRunning);
  }
  setInterval(updateServiceStatus, 2500);
  updateServiceStatus();

  const DEFAULT_RENDER_URL = 'https://myraa-ai-assistant-bfc8.onrender.com';

  // Render Always-On Cloud Heartbeat & Keep-Alive Ping
  async function pingRenderCloud(silent) {
    const url = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    if (!url || url.length < 8) {
      if (cloudIcon) cloudIcon.textContent = '☁️';
      if (cloudLabel) cloudLabel.textContent = 'Set Cloud';
      btnCloudStatus.classList.remove('pill-success');
      return false;
    }
    const res = await MobileBridge.callHttpJson(`${url}/ping`, 'GET');
    if (res && res.ok) {
      if (cloudIcon) cloudIcon.textContent = '🟢';
      if (cloudLabel) cloudLabel.textContent = 'Cloud ON';
      btnCloudStatus.classList.add('pill-success');
      return true;
    } else if (!silent) {
      if (cloudIcon) cloudIcon.textContent = '🟠';
      if (cloudLabel) cloudLabel.textContent = 'Waking...';
      btnCloudStatus.classList.remove('pill-success');
    }
    return false;
  }
  pingRenderCloud(false);
  setInterval(() => pingRenderCloud(true), 240000); // keep-alive every 4 mins while open

  if (btnCloudStatus) {
    btnCloudStatus.addEventListener('click', () => {
      modalSettings.classList.remove('hidden');
      loadAllSettings();
    });
  }

  // Web Speech Fallback Init
  function initWebSpeechRecognition() {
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
  }
  initWebSpeechRecognition();

  btnMicCall.addEventListener('click', async () => {
    if (isListening) stopListeningMode();
    else await startListeningMode();
  });

  async function startListeningMode() {
    MobileBridge.stopSpeaking();
    MobileBridge.vibrate(45);
    isListening = true;
    statusText.textContent = 'Sun rahi hoon...';
    statusDot.classList.add('connected');
    btnMicCall.classList.add('active');
    micIconOff.classList.add('hidden');
    micIconOn.classList.remove('hidden');

    // Prefer Native Android SpeechRecognizer (works reliably in WebView)
    const startedNative = MobileBridge.startNativeListening('hi-IN');
    if (!startedNative) {
      try {
        if (!audioContext) {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          audioContext = new (window.AudioContext || window.webkitAudioContext)();
          const src = audioContext.createMediaStreamSource(micStream);
          analyser = audioContext.createAnalyser();
          analyser.fftSize = 128;
          src.connect(analyser);
        }
        if (speechRecognition) speechRecognition.start();
      } catch (err) {
        console.warn('Mic notice:', err);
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
    if (speechRecognition) {
      try { speechRecognition.stop(); } catch (e) {}
    }
  }

  // Send Command Bar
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
    statusText.textContent = 'MYRAA Speaking...';
    MobileBridge.speak(text);
  }

  if (btnReplayVoice) {
    btnReplayVoice.addEventListener('click', () => {
      const txt = subtitleText.textContent.replace(/^["']|["']$/g, '').trim();
      if (txt) MobileBridge.speak(txt);
    });
  }

  // Core Query Router
  async function handleUserQuery(query) {
    stopListeningMode();
    MobileBridge.vibrate(25);
    subtitleText.textContent = `Piyu: "${query}"`;
    setAvatarState('thinking');
    statusText.textContent = 'Soch rahi hoon...';
    liveLatency.textContent = 'Thinking...';

    const q = query.toLowerCase();
    // Skydive multi-step intent detection
    if (q.startsWith('skydive ') || q.startsWith('dive ') || q.includes('auto control') || (q.includes('youtube') && (q.includes('search') || q.includes('bajao') || q.includes('play')))) {
      await runSkydiveMission(query);
      return;
    }

    if (executeOfflineCommand(query)) return;

    const apiKey = (localStorage.getItem('MYRAA_API_KEY') || '').trim();
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');

    if (apiKey.length > 10) {
      await callGeminiApi(query, apiKey);
    } else if (renderUrl.length > 8) {
      await callRenderCloudChat(query, renderUrl);
    } else {
      speakAndDisplay("Piyu, AI conversations ke liye Settings me Gemini API Key ya Render Backend URL save karein!");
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
      speakAndDisplay("Render backend ko Gemini API key chahiye ya Settings me key save karein.");
    }
  }

  // Fast Offline Device Commands
  function executeOfflineCommand(text) {
    const q = text.toLowerCase();

    if (q === 'youtube' || q === 'youtube kholo' || q === 'open youtube') {
      speakAndDisplay("YouTube open kar rahi hoon, Piyu!");
      setTimeout(() => MobileBridge.openApp('com.google.android.youtube'), 500);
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
      speakAndDisplay(target ? `${target} ko WhatsApp par message bhej rahi hoon!` : "WhatsApp message ready kar rahi hoon!");
      setTimeout(() => MobileBridge.sendWhatsApp(target, message || "Hello!"), 500);
      return true;
    }
    if (q === 'whatsapp' || q === 'whatsapp kholo' || q === 'open whatsapp') {
      speakAndDisplay("WhatsApp open kar rahi hoon!");
      setTimeout(() => MobileBridge.openApp('com.whatsapp'), 500);
      return true;
    }
    if (q.includes('instagram')) {
      speakAndDisplay("Instagram open kar rahi hoon!");
      setTimeout(() => MobileBridge.openApp('com.instagram.android'), 500);
      return true;
    }
    if (q.includes('torch') || q.includes('flashlight')) {
      const turnOn = !(q.includes('off') || q.includes('band'));
      torchState = turnOn;
      MobileBridge.setFlashlight(turnOn);
      speakAndDisplay(turnOn ? "Flashlight ON kar di hai!" : "Flashlight OFF kar di hai!");
      return true;
    }
    if (q.includes('battery')) {
      const b = MobileBridge.getBattery();
      if (b && b.success) {
        speakAndDisplay(`Phone ${b.level}% charged hai${b.isCharging ? ' aur charging par hai' : ''}.`);
        return true;
      }
    }
    if (q.includes('location') || q.includes('kaha hu')) {
      const loc = MobileBridge.getLocation();
      if (loc && loc.success) {
        speakAndDisplay(`GPS coordinates: ${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}.`);
        return true;
      }
    }
    if (q.includes('home screen') || q === 'home') {
      speakAndDisplay("Home screen par aa rahi hoon!");
      setTimeout(() => MobileBridge.pressHome(), 400);
      return true;
    }
    if (q === 'back' || q.includes('piche jao')) {
      speakAndDisplay("Back ja rahi hoon!");
      setTimeout(() => MobileBridge.pressBack(), 350);
      return true;
    }
    if (q.includes('scroll down') || q.includes('niche scroll')) {
      MobileBridge.scrollDirection('down');
      speakAndDisplay("Neeche scroll kar diya!");
      return true;
    }
    if (q.includes('scroll up') || q.includes('upar scroll')) {
      MobileBridge.scrollDirection('up');
      speakAndDisplay("Upar scroll kar diya!");
      return true;
    }
    if (q.includes('screenshot')) {
      speakAndDisplay("Screenshot capture kar rahi hoon!");
      setTimeout(() => MobileBridge.takeScreenshot(), 450);
      return true;
    }
    if (q.includes('lock screen') || q.includes('phone lock')) {
      speakAndDisplay("Screen lock kar rahi hoon!");
      setTimeout(() => MobileBridge.lockScreen(), 450);
      return true;
    }
    if (q.includes('read screen') || q.includes('screen padho')) {
      const txt = MobileBridge.dumpScreenText();
      speakAndDisplay(`Screen par likha hai: ${txt.substring(0, 140)}`);
      return true;
    }
    return false;
  }

  // Skydive Autonomous Multi-Step Screen Pilot
  async function runSkydiveMission(goal) {
    if (isSkydiveRunning) return;
    if (!MobileBridge.isAccessibilityActive()) {
      speakAndDisplay("Skydive Pilot ke liye pehle Accessibility Touch Service enable karein!");
      modalPermissions.classList.remove('hidden');
      return;
    }

    const apiKey = (localStorage.getItem('MYRAA_API_KEY') || '').trim();
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    if (apiKey.length < 10 && renderUrl.length < 8) {
      speakAndDisplay("Skydive AI Pilot ke liye Settings me Gemini API Key ya Render Backend URL add karein!");
      return;
    }

    isSkydiveRunning = true;
    const screenInfo = MobileBridge.getScreenInfo();
    const history = [];
    const maxSteps = 5;

    if (skydiveLogLine) skydiveLogLine.textContent = `🪂 Skydive started: ${goal}`;
    speakAndDisplay(`Skydive Pilot active! "${goal}" execute kar rahi hoon.`);

    try {
      for (let step = 1; step <= maxSteps; step++) {
        const tree = MobileBridge.dumpInteractiveTree();
        if (skydiveLogLine) skydiveLogLine.textContent = `Step ${step}/${maxSteps}: Scanning ${tree.length} UI elements...`;

        let plan = null;
        if (renderUrl.length > 8) {
          const r = await MobileBridge.callHttpJson(`${renderUrl}/api/skydive/plan`, 'POST', {
            goal: goal,
            screenTree: tree,
            screenWidth: screenInfo.width || 1080,
            screenHeight: screenInfo.height || 2400,
            step: step,
            history: history,
            apiKey: apiKey
          });
          if (r && r.ok && r.json && r.json.plan) plan = r.json.plan;
        }

        if (!plan && apiKey.length > 10) {
          plan = await planSkydiveDirectGemini(goal, tree, screenInfo, step, history, apiKey);
        }

        if (!plan) {
          if (skydiveLogLine) skydiveLogLine.textContent = '⚠️ Skydive planner returned no plan.';
          break;
        }

        history.push({ step: step, action: plan.action, reason: plan.reason });
        if (skydiveLogLine) skydiveLogLine.textContent = `Step ${step}: ${plan.action} — ${plan.reason || ''}`;
        if (plan.speech) subtitleText.textContent = plan.speech;

        if (plan.action === 'done') {
          speakAndDisplay(plan.speech || "Skydive mission complete ho gaya Piyu!");
          break;
        } else if (plan.action === 'open_app' && plan.app) {
          MobileBridge.openApp(plan.app);
        } else if (plan.action === 'tap' && plan.x && plan.y) {
          MobileBridge.tap(plan.x, plan.y);
        } else if (plan.action === 'click_text' && plan.text) {
          MobileBridge.clickByText(plan.text);
        } else if (plan.action === 'type_text' && plan.text) {
          MobileBridge.typeText(plan.text);
          await new Promise(r => setTimeout(r, 350));
          MobileBridge.submitInput();
        } else if (plan.action === 'swipe') {
          MobileBridge.scrollDirection(plan.direction || 'down');
        } else if (plan.action === 'back') {
          MobileBridge.pressBack();
        } else if (plan.action === 'home') {
          MobileBridge.pressHome();
        }

        await new Promise(r => setTimeout(r, 1500));
      }
    } catch (err) {
      console.warn('Skydive error:', err);
      if (skydiveLogLine) skydiveLogLine.textContent = `❌ Skydive error: ${err.message}`;
    } finally {
      isSkydiveRunning = false;
    }
  }

  async function planSkydiveDirectGemini(goal, tree, screenInfo, step, history, apiKey) {
    const prompt = `You are MYRAA Skydive Android UI Pilot.
Goal: ${goal}
Screen: ${screenInfo.width}x${screenInfo.height}, Step ${step}
History: ${JSON.stringify(history)}
Visible UI elements: ${JSON.stringify(tree).slice(0, 9000)}
Return ONLY raw JSON:
{"action":"tap|click_text|type_text|swipe|open_app|back|home|done","x":500,"y":1000,"text":"","app":"","direction":"down","speech":"short Hinglish update","reason":"why"}`;
    const payload = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.2 }
    };
    const data = MobileBridge.callGeminiNative('gemini-2.5-flash', apiKey, payload);
    if (data && data.candidates && data.candidates[0]) {
      const txt = data.candidates[0].content.parts[0].text;
      try { return JSON.parse(txt); } catch (e) {}
    }
    return null;
  }

  if (btnStartSkydive && inputSkydiveGoal) {
    btnStartSkydive.addEventListener('click', () => {
      const g = inputSkydiveGoal.value.trim();
      if (g) runSkydiveMission(g);
    });
  }

  // Skydive Touch Pad Chips
  document.querySelectorAll('.touch-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const t = chip.getAttribute('data-touch');
      MobileBridge.vibrate(25);
      switch (t) {
        case 'scroll_up': MobileBridge.scrollDirection('up'); skydiveLogLine.textContent = '⬆️ Scrolled Up'; break;
        case 'scroll_down': MobileBridge.scrollDirection('down'); skydiveLogLine.textContent = '⬇️ Scrolled Down'; break;
        case 'swipe_left': MobileBridge.scrollDirection('left'); skydiveLogLine.textContent = '⬅️ Swiped Left'; break;
        case 'swipe_right': MobileBridge.scrollDirection('right'); skydiveLogLine.textContent = '➡️ Swiped Right'; break;
        case 'tap_center': {
          const d = MobileBridge.getScreenInfo();
          MobileBridge.tap(d.width / 2, d.height / 2);
          skydiveLogLine.textContent = `🎯 Tapped (${Math.round(d.width/2)}, ${Math.round(d.height/2)})`;
          break;
        }
        case 'notifs': MobileBridge.pullNotifications(); skydiveLogLine.textContent = '🔔 Pulled Notifications'; break;
        case 'recents': MobileBridge.pressRecents(); skydiveLogLine.textContent = '🗂️ Opened Recents'; break;
        case 'hud':
          MobileBridge.startFloatingBubble();
          skydiveLogLine.textContent = '🫧 Floating Skydive HUD launched!';
          break;
      }
    });
  });

  // Gemini 2.5 Flash Function Calling Tools
  const geminiTools = [{
    functionDeclarations: [
      { name: "openApp", description: "Opens an Android app", parameters: { type: "OBJECT", properties: { appName: { type: "STRING" } }, required: ["appName"] } },
      { name: "sendWhatsAppMessage", description: "Sends WhatsApp message", parameters: { type: "OBJECT", properties: { contactOrNumber: { type: "STRING" }, message: { type: "STRING" } }, required: ["message"] } },
      { name: "setFlashlight", description: "Turns flashlight on/off", parameters: { type: "OBJECT", properties: { enable: { type: "BOOLEAN" } }, required: ["enable"] } },
      { name: "pressHome", description: "Goes to Android Home", parameters: { type: "OBJECT", properties: {} } },
      { name: "pressBack", description: "Presses Android Back", parameters: { type: "OBJECT", properties: {} } },
      { name: "scrollScreen", description: "Scrolls screen up/down/left/right", parameters: { type: "OBJECT", properties: { direction: { type: "STRING" } }, required: ["direction"] } },
      { name: "tapCoordinates", description: "Taps screen at x,y", parameters: { type: "OBJECT", properties: { x: { type: "NUMBER" }, y: { type: "NUMBER" } }, required: ["x", "y"] } },
      { name: "clickText", description: "Clicks button or text on screen", parameters: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] } },
      { name: "typeText", description: "Types text into visible input box", parameters: { type: "OBJECT", properties: { text: { type: "STRING" } }, required: ["text"] } },
      { name: "readScreenContent", description: "Reads text and elements on screen", parameters: { type: "OBJECT", properties: {} } },
      { name: "takeScreenshot", description: "Takes screenshot", parameters: { type: "OBJECT", properties: {} } },
      { name: "lockScreen", description: "Locks screen", parameters: { type: "OBJECT", properties: {} } },
      { name: "getBatteryStatus", description: "Gets battery percentage", parameters: { type: "OBJECT", properties: {} } }
    ]
  }];

  const systemInstruction = {
    parts: [{
      text: `You are MYRAA, a warm, cute, loyal personal AI companion created by Piyush (Piyu).
Speak in natural, sweet Hindi / Hinglish and address him warmly as Piyu.
You have full Android Super Access & Skydive Touch control. Whenever asked to open apps, tap, scroll, click, type, toggle torch, or read screen, call the matching tool immediately. Keep replies concise so speech sounds natural.`
    }]
  };

  async function callGeminiApi(query, apiKey) {
    const startTime = Date.now();
    try {
      conversationHistory.push({ role: "user", parts: [{ text: query }] });
      if (conversationHistory.length > 10) conversationHistory = conversationHistory.slice(-10);

      const model = "gemini-2.5-flash";
      const payload = { systemInstruction, contents: conversationHistory, tools: geminiTools };

      let data = MobileBridge.callGeminiNative(model, apiKey, payload);
      if (!data) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        data = await res.json();
      }

      liveLatency.textContent = `${Date.now() - startTime}ms`;
      if (data.error) {
        speakAndDisplay(`API notice: ${data.error.message || 'Check API key'}`);
        return;
      }

      const candidate = data.candidates && data.candidates[0];
      if (!candidate || !candidate.content) {
        speakAndDisplay("Maaf kijiye Piyu, response generate nahi ho paya.");
        return;
      }

      const parts = candidate.content.parts || [];
      let replySpeech = "";
      for (const part of parts) {
        if (part.functionCall) {
          const resultText = handleGeminiToolCall(part.functionCall.name, part.functionCall.args || {});
          replySpeech += (replySpeech ? " " : "") + resultText;
        } else if (part.text) {
          replySpeech += (replySpeech ? " " : "") + part.text;
        }
      }

      conversationHistory.push(candidate.content);
      speakAndDisplay(replySpeech || "Command execute kar diya hai Piyu!");
    } catch (err) {
      console.error("Gemini error:", err);
      executeOfflineCommand(query);
    }
  }

  function handleGeminiToolCall(name, args) {
    switch (name) {
      case "sendWhatsAppMessage":
        MobileBridge.sendWhatsApp(args.contactOrNumber || "", args.message || "");
        return `WhatsApp message dispatch kar diya!`;
      case "takeScreenshot": MobileBridge.takeScreenshot(); return "Screenshot capture kar liya!";
      case "lockScreen": MobileBridge.lockScreen(); return "Screen lock kar di!";
      case "clickText": MobileBridge.clickByText(args.text); return `${args.text} par click kar diya!`;
      case "typeText": MobileBridge.typeText(args.text); return `${args.text} type kar diya!`;
      case "tapCoordinates": MobileBridge.tap(args.x || 500, args.y || 1000); return `Screen par tap kar diya!`;
      case "openApp": MobileBridge.openApp(args.appName || "youtube"); return `${args.appName} open kar rahi hoon!`;
      case "setFlashlight": MobileBridge.setFlashlight(!!args.enable); return args.enable ? "Flashlight ON!" : "Flashlight OFF!";
      case "pressHome": MobileBridge.pressHome(); return "Home screen par aa gaye!";
      case "pressBack": MobileBridge.pressBack(); return "Back kiya!";
      case "scrollScreen": MobileBridge.scrollDirection(args.direction || 'down'); return `${args.direction || 'down'} scroll kar diya!`;
      case "getBatteryStatus": { const b = MobileBridge.getBattery(); return `Battery ${b.level}% hai.`; }
      case "readScreenContent": return `Screen par dikh raha hai: ${MobileBridge.dumpScreenText().substring(0, 120)}`;
      default: MobileBridge.executeMobileTool(name, args); return "Ho gaya!";
    }
  }

  // Quick Action Pills
  document.querySelectorAll('.pill-action').forEach(btn => {
    btn.addEventListener('click', () => {
      const tool = btn.getAttribute('data-tool');
      MobileBridge.vibrate(25);
      switch (tool) {
        case 'open_youtube': speakAndDisplay("YouTube open kar rahi hoon!"); setTimeout(() => MobileBridge.openApp('com.google.android.youtube'), 450); break;
        case 'open_whatsapp': speakAndDisplay("WhatsApp open kar rahi hoon!"); setTimeout(() => MobileBridge.openApp('com.whatsapp'), 450); break;
        case 'mobile_home': speakAndDisplay("Home screen!"); setTimeout(() => MobileBridge.pressHome(), 350); break;
        case 'mobile_back': MobileBridge.pressBack(); break;
        case 'mobile_torch':
          torchState = !torchState;
          MobileBridge.setFlashlight(torchState);
          btn.textContent = torchState ? '🔦 Torch ON' : '🔦 Torch';
          speakAndDisplay(torchState ? "Flashlight on kar di!" : "Flashlight off kar di!");
          break;
        case 'mobile_location': {
          const loc = MobileBridge.getLocation();
          speakAndDisplay(loc.success ? `Location: ${loc.latitude.toFixed(3)}, ${loc.longitude.toFixed(3)}` : "GPS on karein.");
          break;
        }
        case 'mobile_battery': {
          const b = MobileBridge.getBattery();
          if (b.success) speakAndDisplay(`Battery ${b.level}% hai${b.isCharging ? ' (Charging)' : ''}.`);
          break;
        }
        case 'mobile_read': {
          const t = MobileBridge.dumpScreenText();
          speakAndDisplay(`Screen scan: ${t.substring(0, 110)}`);
          break;
        }
        case 'mobile_screenshot': speakAndDisplay("Screenshot le rahi hoon!"); setTimeout(() => MobileBridge.takeScreenshot(), 450); break;
        case 'mobile_lock': speakAndDisplay("Screen lock!"); setTimeout(() => MobileBridge.lockScreen(), 400); break;
      }
    });
  });

  // Voice Quick Cards on Main Screen
  const voiceQuickCards = document.querySelectorAll('.voice-quick-card');
  voiceQuickCards.forEach(card => {
    card.addEventListener('click', () => {
      const eng = card.getAttribute('data-engine');
      const v = card.getAttribute('data-voice');
      localStorage.setItem('MYRAA_VOICE_ENGINE', eng);
      if (eng === 'render') localStorage.setItem('MYRAA_RENDER_VOICE', v);
      voiceQuickCards.forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      loadAllSettings();
      speakAndDisplay("Namaste Piyu! Yeh meri nayi cute voice hai, kaisi lag rahi hai?");
    });
  });

  // Permissions & Overlay Toggle
  btnAccessibility.addEventListener('click', () => modalPermissions.classList.remove('hidden'));
  btnClosePerms.addEventListener('click', () => modalPermissions.classList.add('hidden'));
  btnGrantAccess.addEventListener('click', () => MobileBridge.openAccessibilitySettings());
  btnGrantOverlay.addEventListener('click', () => MobileBridge.openOverlaySettings());
  if (btnOpenPermsFromSettings) {
    btnOpenPermsFromSettings.addEventListener('click', () => {
      modalSettings.classList.add('hidden');
      modalPermissions.classList.remove('hidden');
    });
  }

  btnOverlayToggle.addEventListener('click', () => {
    MobileBridge.vibrate(35);
    if (MobileBridge.isOverlayServiceRunning()) {
      MobileBridge.stopFloatingBubble();
      btnOverlayToggle.classList.remove('pill-success');
    } else {
      MobileBridge.startFloatingBubble();
      btnOverlayToggle.classList.add('pill-success');
    }
  });

  // Local Server 3002 Modal
  function updateServerDisplay() {
    const s = MobileBridge.getServerInfo();
    if (s && s.running) {
      if (serverLocalUrl) serverLocalUrl.textContent = s.localUrl;
      if (serverWifiUrl) serverWifiUrl.textContent = s.wifiUrl;
    }
  }
  setInterval(updateServerDisplay, 5000);
  updateServerDisplay();

  if (btnServerStatus) btnServerStatus.addEventListener('click', () => { updateServerDisplay(); modalServer.classList.remove('hidden'); });
  if (btnCloseServer) btnCloseServer.addEventListener('click', () => modalServer.classList.add('hidden'));
  if (btnCopyLocalUrl) btnCopyLocalUrl.addEventListener('click', () => navigator.clipboard.writeText(serverLocalUrl.textContent));
  if (btnCopyWifiUrl) btnCopyWifiUrl.addEventListener('click', () => navigator.clipboard.writeText(serverWifiUrl.textContent));

  // Settings Modal Management
  function syncVoicePanelVisibility() {
    const eng = selectVoiceEngine ? selectVoiceEngine.value : 'render';
    if (renderVoiceConfig) renderVoiceConfig.style.display = eng === 'render' ? 'block' : 'none';
    if (colabConfig) colabConfig.style.display = eng === 'colab' ? 'block' : 'none';
    if (elevenLabsConfig) elevenLabsConfig.style.display = eng === 'elevenlabs' ? 'block' : 'none';
  }

  function loadAllSettings() {
    if (inputRenderUrl) inputRenderUrl.value = localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL;
    if (inputApiKey) inputApiKey.value = localStorage.getItem('MYRAA_API_KEY') || '';
    if (inputColabUrl) inputColabUrl.value = localStorage.getItem('MYRAA_COLAB_VOICE_URL') || '';

    const savedEng = localStorage.getItem('MYRAA_VOICE_ENGINE') || 'render';
    if (selectVoiceEngine) selectVoiceEngine.value = savedEng;
    const savedRenderVoice = localStorage.getItem('MYRAA_RENDER_VOICE') || 'myraa_sweet';
    if (selectRenderVoice) selectRenderVoice.value = savedRenderVoice;

    syncVoicePanelVisibility();

    const p = localStorage.getItem('MYRAA_VOICE_PITCH') || '1.28';
    const s = localStorage.getItem('MYRAA_VOICE_SPEED') || '1.00';
    if (rangePitch) rangePitch.value = p;
    if (labelPitch) labelPitch.textContent = `Pitch: ${p}x`;
    if (rangeSpeed) rangeSpeed.value = s;
    if (labelSpeed) labelSpeed.textContent = `Speed: ${s}x`;
    if (inputElevenKey) inputElevenKey.value = localStorage.getItem('MYRAA_ELEVEN_KEY') || '';
    if (inputElevenVoice) inputElevenVoice.value = localStorage.getItem('MYRAA_ELEVEN_VOICE') || '21m00Tcm4TlvDq8ikWAM';
    MobileBridge.setVoiceSettings(parseFloat(p), parseFloat(s));
  }
  loadAllSettings();

  btnSettings.addEventListener('click', () => {
    modalSettings.classList.remove('hidden');
    if (testResultBox) testResultBox.classList.add('hidden');
    if (renderResultBox) renderResultBox.classList.add('hidden');
    loadAllSettings();
  });
  btnCloseSettings.addEventListener('click', () => modalSettings.classList.add('hidden'));

  // Render URL Save & Ping Test
  if (btnSaveRender && inputRenderUrl) {
    btnSaveRender.addEventListener('click', () => {
      const url = inputRenderUrl.value.trim().replace(/\/+$/, '');
      localStorage.setItem('MYRAA_RENDER_URL', url);
      pingRenderCloud(false);
      speakAndDisplay("Render Cloud Server URL save ho gaya hai Piyu!");
    });
  }
  if (btnTestRender && inputRenderUrl && renderResultBox) {
    btnTestRender.addEventListener('click', async () => {
      const url = inputRenderUrl.value.trim().replace(/\/+$/, '');
      if (!url) {
        renderResultBox.className = 'test-result-box error';
        renderResultBox.innerHTML = 'Pehle apna Render URL paste karein (e.g. https://myraa-ai-backend.onrender.com)';
        renderResultBox.classList.remove('hidden');
        return;
      }
      renderResultBox.className = 'test-result-box';
      renderResultBox.innerHTML = 'Pinging Render Cloud Server...';
      renderResultBox.classList.remove('hidden');
      const res = await MobileBridge.callHttpJson(`${url}/health`, 'GET');
      if (res && res.ok && res.json) {
        localStorage.setItem('MYRAA_RENDER_URL', url);
        renderResultBox.className = 'test-result-box success';
        renderResultBox.innerHTML = `<strong>✅ Render Server Online!</strong><br>Uptime: ${res.json.uptimeSeconds || 0}s | Voices ready: ${(res.json.voices || []).length}`;
        pingRenderCloud(false);
        speakAndDisplay("Render cloud server connected hai Piyu! Ab meri cute voice hamesha online rahegi.");
      } else {
        renderResultBox.className = 'test-result-box error';
        renderResultBox.innerHTML = `<strong>❌ Connection Failed</strong><br>${res.error || ('HTTP ' + res.status)}. Check URL and Render status.`;
      }
    });
  }

  // Gemini Key Save & Test
  btnSaveKey.addEventListener('click', () => {
    const val = inputApiKey.value.trim().replace(/^["']|["']$/g, '');
    localStorage.setItem('MYRAA_API_KEY', val);
    speakAndDisplay("Gemini API Key save ho gaya!");
  });

  if (btnTestKey && testResultBox) {
    btnTestKey.addEventListener('click', async () => {
      const key = inputApiKey.value.trim().replace(/^["']|["']$/g, '');
      if (!key) {
        testResultBox.className = 'test-result-box error';
        testResultBox.innerHTML = '⚠️ Pehle Gemini API Key paste karein.';
        testResultBox.classList.remove('hidden');
        return;
      }
      if (testBtnSpinner) testBtnSpinner.classList.remove('hidden');
      btnTestKey.disabled = true;
      testResultBox.className = 'test-result-box';
      testResultBox.innerHTML = 'Connecting to Google Gemini...';
      testResultBox.classList.remove('hidden');
      await new Promise(r => setTimeout(r, 50));

      let verified = false, usedModel = '', errDetail = '', elapsed = 0;
      const nativeCheck = MobileBridge.testGeminiApiKey(key);
      if (nativeCheck) {
        elapsed = nativeCheck.latencyMs || 0;
        verified = !!nativeCheck.ok;
        usedModel = nativeCheck.model || 'gemini-2.5-flash';
        errDetail = nativeCheck.error || '';
      }
      if (testBtnSpinner) testBtnSpinner.classList.add('hidden');
      btnTestKey.disabled = false;

      if (verified) {
        localStorage.setItem('MYRAA_API_KEY', key);
        testResultBox.className = 'test-result-box success';
        testResultBox.innerHTML = `<strong>✅ Connected!</strong> (${usedModel} in ${elapsed}ms)`;
        speakAndDisplay("API Key verified ho gaya Piyu!");
      } else {
        testResultBox.className = 'test-result-box error';
        testResultBox.innerHTML = `<strong>❌ Test Failed</strong><br>${errDetail}`;
      }
    });
  }

  // Voice Settings Events
  if (selectVoiceEngine) {
    selectVoiceEngine.addEventListener('change', () => {
      localStorage.setItem('MYRAA_VOICE_ENGINE', selectVoiceEngine.value);
      syncVoicePanelVisibility();
    });
  }
  if (selectRenderVoice) {
    selectRenderVoice.addEventListener('change', () => {
      localStorage.setItem('MYRAA_RENDER_VOICE', selectRenderVoice.value);
    });
  }
  if (inputColabUrl) {
    inputColabUrl.addEventListener('input', () => {
      localStorage.setItem('MYRAA_COLAB_VOICE_URL', inputColabUrl.value.trim());
    });
  }
  if (btnSaveEleven) {
    btnSaveEleven.addEventListener('click', () => {
      localStorage.setItem('MYRAA_ELEVEN_KEY', inputElevenKey.value.trim());
      localStorage.setItem('MYRAA_ELEVEN_VOICE', inputElevenVoice.value.trim() || '21m00Tcm4TlvDq8ikWAM');
      speakAndDisplay("ElevenLabs credentials save ho gaye!");
    });
  }
  if (rangePitch) {
    rangePitch.addEventListener('input', () => {
      labelPitch.textContent = `Pitch: ${rangePitch.value}x`;
      localStorage.setItem('MYRAA_VOICE_PITCH', rangePitch.value);
      MobileBridge.setVoiceSettings(parseFloat(rangePitch.value), parseFloat(rangeSpeed.value));
    });
  }
  if (rangeSpeed) {
    rangeSpeed.addEventListener('input', () => {
      labelSpeed.textContent = `Speed: ${rangeSpeed.value}x`;
      localStorage.setItem('MYRAA_VOICE_SPEED', rangeSpeed.value);
      MobileBridge.setVoiceSettings(parseFloat(rangePitch.value), parseFloat(rangeSpeed.value));
    });
  }
  if (btnTestVoice) {
    btnTestVoice.addEventListener('click', () => {
      speakAndDisplay("Namaste Piyu! Main MYRAA hoon, aapki personal AI companion. Meri aawaz ab bilkul soft, sweet aur natural hai!");
    });
  }
  if (btnOpenTtsSettings) {
    btnOpenTtsSettings.addEventListener('click', () => MobileBridge.openTtsSettings());
  }

  // Memories Modal (Local + Render Cloud Sync)
  btnOpenMemories.addEventListener('click', () => {
    modalMemories.classList.remove('hidden');
    loadMemories();
  });
  btnCloseMemories.addEventListener('click', () => modalMemories.classList.add('hidden'));

  async function loadMemories() {
    let items = JSON.parse(localStorage.getItem('MYRAA_MEMORIES') || 'null') || [
      { title: "Piyush (Piyu)", detail: "Creator | Language: Hindi/Hinglish" },
      { title: "Skydive Pilot", detail: "Touch Control, Accessibility Tree & Floating HUD" }
    ];
    const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
    if (renderUrl.length > 8) {
      const res = await MobileBridge.callHttpJson(`${renderUrl}/api/memories`, 'GET');
      if (res && res.ok && res.json && Array.isArray(res.json.memories)) {
        items = res.json.memories;
        localStorage.setItem('MYRAA_MEMORIES', JSON.stringify(items));
      }
    }
    memoriesList.innerHTML = items.map(m => `
      <div class="perm-card">
        <div class="perm-info">
          <h4>${m.title}</h4>
          <p>${m.detail}</p>
        </div>
      </div>
    `).join('');
  }

  if (btnAddMemory && inputNewMemory) {
    btnAddMemory.addEventListener('click', async () => {
      const txt = inputNewMemory.value.trim();
      if (!txt) return;
      inputNewMemory.value = '';
      const list = JSON.parse(localStorage.getItem('MYRAA_MEMORIES') || '[]');
      const newMem = { title: 'Note', detail: txt };
      list.push(newMem);
      localStorage.setItem('MYRAA_MEMORIES', JSON.stringify(list));

      const renderUrl = (localStorage.getItem('MYRAA_RENDER_URL') || DEFAULT_RENDER_URL).trim().replace(/\/+$/, '');
      if (renderUrl.length > 8) {
        await MobileBridge.callHttpJson(`${renderUrl}/api/memories`, 'POST', newMem);
      }
      loadMemories();
    });
  }
})();
