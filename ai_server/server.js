// server.js (single file, inline config)
const express = require('express');
const { twiml } = require('twilio');
const admin = require('firebase-admin');
const fs = require('fs');
const os = require('os');
const path = require('path');
const FormData = require('form-data'); // multipart for Groq STT

// If you don't have node-fetch installed, run: npm i node-fetch form-data express twilio firebase-admin
async function getFetch() {
  try {
    const nf = require('node-fetch');
    return nf.default || nf;
  } catch (e) {
    const nf = await import('node-fetch');
    return nf.default;
  }
}

const app = express();
app.use(express.urlencoded({ extended: false })); // Twilio webhooks (x-www-form-urlencoded)
app.use(express.json());

// ================= CONFIG (INLINE) =================
// Replace with your rotated credentials
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || 'YOUR_TWILIO_ACCOUNT_SID';
const TWILIO_AUTH_TOKEN  = process.env.TWILIO_AUTH_TOKEN  || 'YOUR_TWILIO_AUTH_TOKEN';

const GROQ_API_KEY = process.env.GROQ_API_KEY || 'YOUR_GROQ_API_KEY';
const GROQ_STT_MODEL = 'whisper-large-v3';          // Groq-supported STT model
const GROQ_CHAT_MODEL = 'llama-3.3-70b-versatile';  // Valid Groq model
const ENABLE_ONE_SHOT_LLM = true;                   // set false to skip LLM and use fallback parser
const RETRIES = 3;                                  // network retry attempts
const RETRY_BASE_MS = 500;                          // initial backoff
// ==================================================

// ---------- Firebase setup ----------
// IMPORTANT: Place your medsync-nxtgen-5579 service account JSON here
const serviceAccount = require('./medsync_credentials.json');
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});
const db = admin.firestore();

// ---------- Utils ----------
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const toNumOrNull = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const normalizeType = (t, bloodGroup, units) => {
  const x = (t || '').toString().toLowerCase().trim();
  if (x === 'blood_request') return 'blood';
  if (['blood', 'emergency', 'medicine', 'consultation'].includes(x)) return x;
  if ((bloodGroup || '').trim() || Number(units) > 0) return 'blood';
  return 'emergency';
};

const normalizeUrgencyLower = (u) => {
  const x = (u || '').toString().toLowerCase().trim();
  if (x === 'life_threatening' || x === 'critical') return 'high';
  if (['low', 'medium', 'high'].includes(x)) return x;
  return 'medium';
};

const titleCase = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s;

async function postCommunityAlert(message) {
  if (!message || message.length < 3) return;
  try {
    const ref = admin.database().ref('community_posts').push();
    await ref.set({
      text: message,
      uid: 'voice-sos-system',
      ts: admin.database.ServerValue.TIMESTAMP
    });
    console.log(`📣 community_posts/${ref.key}`);
  } catch (err) {
    console.error('❌ Community Alert Failed (RTDB not initialized?):', err.message);
  }
}

async function pushToFirebase(data, meta = {}) {
  try {
    const callerNum = meta.caller || 'Unknown';
    const transcript = data.description || 'Voice SOS - No description.';

    // Attempt to lookup existing patient by phone number
    let patientName = `Voice Caller (${callerNum})`;
    let patientId = `voice_${callerNum.replace(/\s+/g, '')}`;

    try {
      // Normalize caller number for lookup (remove + sign and spaces)
      const cleanNum = callerNum.replace(/\D/g, '');

      // ONLY attempt lookup if we have a valid-looking number (at least 7 digits)
      if (cleanNum && cleanNum.length >= 7) {
        const userSnapshot = await db.collection('users')
          .where('phone', '>=', cleanNum.slice(-10)) // Match last 10 digits to catch variations
          .limit(1)
          .get();

        if (!userSnapshot.empty) {
          const userData = userSnapshot.docs[0].data();
          patientName = `${userData.name} (via Voice)`;
          patientId = userData.uid;
          console.log(`👤 Linked call to existing patient: ${userData.name}`);
        }
      } else {
        console.log('ℹ️ Skipping patient lookup for anonymous or invalid number.');
      }
    } catch (err) {
      console.warn('⚠️ Patient lookup failed:', err.message);
    }

    // Combine location info if provided by Twilio
    const twilioGeo = [meta.city, meta.state, meta.zip, meta.country].filter(Boolean).join(', ');
    const combinedLocation = data.locationText && data.locationText !== 'Unknown'
      ? `${data.locationText} (${twilioGeo})`
      : twilioGeo || 'Unknown Location';

    const appointmentId = `voice_${Date.now()}`;
    await db.collection('appointments').doc(appointmentId).set({
      id: appointmentId,
      patientId: patientId,
      patientName: patientName,
      patientAge: Number(data.age || 0),
      patientSymptoms: transcript,
      patientHistory: data.history || '',
      doctorId: '',
      doctorName: '',
      hospitalId: (data.hospitalId || '').toString(),
      hospitalName: (data.hospital || '').toString(),
      slotId: 'voice_slot',
      time: new Date().toISOString(),
      status: 'awaiting_review',
      type: 'voice_call',
      ai_remedy: data.alertMessage || 'Emergency Triage',
      ai_medicine: transcript,
      doctor_opinion: `Caller Number: ${callerNum}\nLocation: ${combinedLocation}`,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      callSid: meta.callSid || '',
      locationText: combinedLocation,
      patientPhone: callerNum,
      voiceTranscript: meta.transcript || '',
    });

    console.log(`✅ SUCCESS: Pushed to Appointments: ${appointmentId} | Patient: ${patientName}`);

  } catch (error) {
    console.error('❌ Failed to push to Firestore:', error);
  }
}

async function downloadTwilioRecording(recordingUrl) {
  const f = await getFetch();
  const url = `${recordingUrl}.wav`;
  const outPath = path.join(os.tmpdir(), `temp_audio_${Date.now()}.wav`);
  const authToken = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64');
  console.log(`[DEBUG] Attempting download for: ${url}`);
  console.log(`[DEBUG] Using Account SID prefix: ${TWILIO_ACCOUNT_SID.substring(0, 6)}...`);

  const res = await f(url, { headers: { Authorization: `Basic ${authToken}` } });
  if (!res.ok) {
    console.error(`[DEBUG] Twilio Auth Header used: Basic ${authToken.substring(0, 8)}...`);
    throw new Error(`Recording download failed: ${res.status} ${res.statusText}`);
  }

  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(outPath);
    res.body.pipe(w);
    res.body.on('error', reject);
    w.on('finish', resolve);
  });
  return outPath;
}

async function groqTranscribe(filePath) {
  const f = await getFetch();
  const tryModels = [GROQ_STT_MODEL, 'whisper-large-v3']; // fallback list
  let lastErr;

  for (const model of tryModels) {
    for (let attempt = 1; attempt <= RETRIES; attempt++) {
      try {
        const form = new FormData();
        form.append('file', fs.createReadStream(filePath));
        form.append('model', model);
        // Optional hints:
        // form.append('temperature', '0');
        // form.append('language', 'hi');

        const res = await f('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${GROQ_API_KEY}`, ...form.getHeaders() },
          body: form
        });

        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          // if model not found, try next model
          if (res.status === 404 && /model_not_found/i.test(txt)) {
            console.warn(`Model ${model} not found on Groq, trying next...`);
            lastErr = new Error(`Model ${model} not found`);
            break; // break retry loop, go to next model
          }
          // transient errors: retry
          if (res.status === 429 || res.status >= 500) {
            const wait = RETRY_BASE_MS * Math.pow(2, attempt - 1);
            console.warn(`Groq STT ${res.status}. Retry ${attempt}/${RETRIES} after ${wait}ms`);
            await sleep(wait);
            continue;
          }
          throw new Error(`Groq STT error: ${res.status} ${res.statusText} ${txt}`);
        }

        const js = await res.json();
        if (!js?.text) throw new Error('Groq STT returned no text');
        return js.text.trim();
      } catch (e) {
        lastErr = e;
        if (attempt >= RETRIES) console.warn(`STT attempt with ${model} failed:`, e.message);
      }
    }
  }
  throw lastErr || new Error('All STT attempts failed');
}

async function oneShotAnalysis(transcript, from = '') {
  if (!ENABLE_ONE_SHOT_LLM) return fallbackParse(transcript);

  const f = await getFetch();
  const system = [
    'You are MedSync AI Triage Assistant, an expert medical agent.',
    'Your goal is to extract clinical information from patient voice transcripts.',
    'Return ONLY minified JSON (no prose) with these keys:',
    '{',
    '  "type": "blood|emergency|medicine|consultation",',
    '  "urgency": "low|medium|high|life_threatening",',
    '  "description": "Professional 1-sentence triage summary (max 150 chars)",',
    '  "locationText": "Area/Landmark/Pincode if mentioned",',
    '  "hospital": "Specific hospital name if mentioned",',
    '  "bloodGroup": "Blood group if requested",',
    '  "units": integer units if blood requested,',
    '  "language": "Detected language (hi/en/etc)",',
    '  "symptoms": "List of key symptoms mentioned",',
    '  "specialty": "Suggested doctor specialty (e.g., Cardiology, Orthopedics)",',
    '  "alertMessage": "Urgent triage note for the doctor"',
    '}',
    'Clinical Urgency Guide:',
    '- Life-threatening: Chest pain, severe bleeding, difficulty breathing, major trauma.',
    '- High: High fever, minor trauma, severe pain.',
    '- Medium: Booking a general checkup or follow-up.',
    'Be precise. If anonymous, use "Patient".'
  ].join(' ');

  const basePayload = {
    model: GROQ_CHAT_MODEL,
    temperature: 0.2,
    max_tokens: 350,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Transcript: "${transcript}"\nCaller: "${from}"` }
    ]
  };

  // Try with JSON mode first, then without
  const payloads = [
    { ...basePayload, response_format: { type: 'json_object' } },
    { ...basePayload }
  ];

  let lastErr;
  for (const payload of payloads) {
    for (let attempt = 1; attempt <= RETRIES; attempt++) {
      try {
        const res = await f('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${GROQ_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          const t = await res.text().catch(() => '');
          if (res.status === 429 || res.status >= 500) {
            const wait = RETRY_BASE_MS * Math.pow(2, attempt - 1);
            console.warn(`Groq LLM ${res.status}. Retry ${attempt}/${RETRIES} after ${wait}ms`);
            await sleep(wait);
            continue;
          }
          throw new Error(`Groq LLM error: ${res.status} ${res.statusText} ${t}`);
        }

        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content || '{}';
        let obj;
        try {
          obj = JSON.parse(content);
        } catch {
          const s = content.indexOf('{');
          const e = content.lastIndexOf('}');
          obj = JSON.parse(content.slice(s, e + 1));
        }

        // Support either flat or {incident: {...}}
        const o = obj.incident ? obj.incident : obj;

        // Standardize output: Ensure strings for UI compatibility
        const ensureString = (val) => {
          if (Array.isArray(val)) return val.join(', ');
          return (val || '').toString();
        };

        return {
          type: (o.type || '').toString().toLowerCase(),
          urgency: (o.urgency || o.severity || 'medium').toString().toLowerCase(),
          description: ensureString(o.description || o.triage_summary || 'Voice SOS - No description.'),
          locationText: ensureString(o.locationText || o.location_text || ''),
          hospital: ensureString(o.hospital || ''),
          bloodGroup: ensureString(o.bloodGroup || o.blood_group || ''),
          units: Number(o.units || 0),
          language: (o.language || 'en').toString().toLowerCase(),
          alertMessage: ensureString(o.alertMessage || o.alert_message || o.symptoms || ''),
          symptoms: ensureString(o.symptoms || ''),
          specialty: ensureString(o.specialty || ''),
          // Optional passthroughs
          lat: toNumOrNull(o.lat),
          lng: toNumOrNull(o.lng),
          addressName: ensureString(o.addressName || o.address_name || '')
        };
      } catch (e) {
        lastErr = e;
        if (attempt >= RETRIES) console.warn('LLM attempt failed:', e.message);
      }
    }
  }
  console.warn('LLM failed, using fallback parser.');
  return fallbackParse(transcript);
}

// Simple fallback parse if LLM fails or disabled
function fallbackParse(transcript) {
  const bgMatch = (transcript.match(/\b(AB|A|B|O)[+-]\b/i) || [''])[0].toUpperCase();
  const unitsMatch = transcript.match(/\b(\d{1,2})\s*(unit|units|bag|bags)\b/i);
  const urgency = /\b(bleeding|behosh|serious|emergency|turant|immediate|accident|fire|aag)\b/i.test(transcript)
    ? 'high' : 'medium';
  return {
    type: bgMatch ? 'blood' : 'emergency',
    description: transcript.slice(0, 120) || 'Voice SOS - No description.',
    bloodGroup: bgMatch || '',
    urgency,
    locationText: '',
    units: unitsMatch ? parseInt(unitsMatch[1], 10) : (bgMatch ? 1 : 0),
    hospital: '',
    language: 'en',
    alertMessage: ''
  };
}

// ---------- Routes ----------
app.get('/health', (req, res) => res.json({ ok: true }));

// Optional: list Groq models for debugging
app.get('/debug/models', async (req, res) => {
  try {
    const f = await getFetch();
    const r = await f('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${GROQ_API_KEY}` }
    });
    const js = await r.json();
    res.json({
      available_whisper: (js.data || []).map(m => m.id).filter(id => /whisper/i.test(id)),
      all: (js.data || []).map(m => m.id)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Twilio IVR entrypoint
app.post('/voice_sos', (req, res) => {
  console.log('--- /voice_sos ---');
  const from = req.body.From || 'Unknown';
  console.log(`Incoming call from: ${from} (${req.body.FromCity || 'Unknown City'})`);

  const response = new twiml.VoiceResponse();
  response.say('Welcome to MedSync AI Assistant. Please state your emergency or consultation request after the beep. Press star when finished.');
  response.record({
    action: '/recording_complete',
    recordingStatusCallback: `/handle_recording?From=${encodeURIComponent(from)}`,
    recordingStatusCallbackEvent: ['completed'],
    finishOnKey: '*',
    playBeep: true,
    trim: 'do-not-trim',
    timeout: 3,
    maxLength: 30
  });
  res.type('text/xml').send(response.toString());
});

// Small “thank you” TwiML after the caller finishes
app.post('/recording_complete', (req, res) => {
  console.log('--- /recording_complete ---');
  const response = new twiml.VoiceResponse();
  response.say('Thank you. Your request is being shared with MedSync doctors. Goodbye.');
  response.hangup();
  res.type('text/xml').send(response.toString());
});

// Handle Twilio recording callback (background)
app.post('/handle_recording', async (req, res) => {
  console.log('--- /handle_recording (background) ---');
  // Debug: Log params to see what Twilio is actually sending
  // console.log('Body:', req.body);
  // console.log('Query:', req.query);

  const { RecordingUrl, RecordingStatus, CallSid, FromCity, FromState, FromZip, FromCountry } = req.body;

  // Extract number from priority: Query Param > Request Body > Default
  const From = req.query.From || req.body.From || '';

  console.log(`[EVENT] Status: ${RecordingStatus} | CallSid: ${CallSid} | Caller: ${From || 'Unknown'}`);

  if (RecordingStatus && RecordingStatus !== 'completed') {
    return res.status(200).send('Ignored');
  }
  if (!RecordingUrl) return res.status(400).send('No Recording URL');

  let audioFilePath;
  try {
    console.log('Downloading audio from Twilio...');
    audioFilePath = await downloadTwilioRecording(RecordingUrl);

    console.log('Transcribing via Groq STT...');
    const transcript = await groqTranscribe(audioFilePath);
    console.log(`Transcript: "${transcript}"`);

    console.log('Analyzing and Triage via LLM...');
    const structured = await oneShotAnalysis(transcript, From);

    await pushToFirebase(structured, {
      caller: From,
      callSid: CallSid,
      city: FromCity,
      state: FromState,
      zip: FromZip,
      country: FromCountry,
      transcript: transcript
    });

  } catch (error) {
    console.error('🚨 Pipeline error:', error);
  } finally {
    if (audioFilePath && fs.existsSync(audioFilePath)) {
      fs.unlinkSync(audioFilePath);
    }
  }
  res.status(200).send('OK');
});

// ---------- Server start ----------
const PORT = 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log('Ready for Twilio calls!');
});