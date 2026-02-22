# 🏥 MedSync — Smart Healthcare Digital Ecosystem

> **MedSync** is a full-stack, AI-powered healthcare platform that connects patients, doctors, and hospitals in real time. It features voice-based SOS triage, AI chat assistance, appointment booking, HIPAA compliance tracking, and more — all powered by Firebase, Groq AI, and a local LLM.

---

## 📁 Project Structure

```
MedSync-abhishek/
├── MedSync/          # Flutter mobile application (Android, iOS, Web, Desktop)
└── ai_server/        # Node.js backend for Voice SOS & AI Triage
```

---

## ✨ Features

### 🩺 Patient Dashboard
- Book appointments with doctors by specialization
- AI-powered **Symptom Triage Chat** (multi-turn conversation with a local LLM)
- **General AI Medical Chat** with message history and context retention
- SOS button — captures GPS location, sends it to Firebase, and dials emergency services
- View and manage upcoming/past appointments
- Download appointment summaries as **PDF reports**
- Edit personal health profile (age, blood group, allergies, medical history)

### 👨‍⚕️ Doctor Dashboard
- Real-time appointment queue with live Firebase updates
- Review patient AI triage summaries and suggest prescription notes
- Handle incoming **Voice Call SOS** requests (displayed as emergency cards)
- Manage availability slots and approve/reject slot booking requests
- Medical review screen for detailed patient histories

### 🏨 Hospital Dashboard
- Full slot management: create, edit, and delete time slots
- Resource management (beds, ICU, OT, equipment)
- Compliance & HIPAA status tracking
- Approve or reject doctor slot requests

### 🤖 AI & Voice Intelligence (`ai_server`)
- **Twilio IVR Integration**: Patients call a dedicated number, record a voice message
- **Groq Whisper STT**: Transcribes the audio using `whisper-large-v3`
- **Groq LLaMA-3.3 LLM**: One-shot triage analysis — extracts emergency type, urgency, blood group, location, and suggested specialty
- Auto-pushes structured data into Firebase Firestore as an appointment of type `voice_call`
- Attempts to match caller phone number to an existing registered patient
- Fallback regex-based parser if the LLM is unavailable

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| Mobile App | Flutter 3.x (Dart) |
| State Management | Provider |
| Backend / Database | Firebase Firestore, Firebase Auth |
| AI Chat (on-device) | LM Studio → `google/gemma-3-4b` (OpenAI-compatible API) |
| Voice SOS Server | Node.js + Express |
| Speech-to-Text | Groq API (`whisper-large-v3`) |
| LLM Triage | Groq API (`llama-3.3-70b-versatile`) |
| Twilio | Voice Call IVR & Recording |
| PDF Generation | `pdf` + `printing` Flutter packages |
| Fonts | Google Fonts (via `google_fonts`) |

---

## 🚀 Getting Started

### Prerequisites

- [Flutter SDK](https://flutter.dev/docs/get-started/install) `^3.10.7`
- [Node.js](https://nodejs.org/) `v18+`
- A Firebase project with **Firestore** and **Authentication** enabled
- A [Twilio](https://www.twilio.com/) account with a phone number
- A [Groq](https://groq.com/) API key
- [LM Studio](https://lmstudio.ai/) running locally (for in-app AI chat)

---

## 📱 Flutter App Setup (`MedSync/`)

### 1. Install Dependencies

```bash
cd MedSync
flutter pub get
```

### 2. Firebase Setup

- Go to [Firebase Console](https://console.firebase.google.com/) and create a project.
- Enable **Email/Password Authentication** and **Cloud Firestore**.
- Run `flutterfire configure` to generate `lib/firebase_options.dart`.
- Place your `google-services.json` in `android/app/` and `GoogleService-Info.plist` in `ios/Runner/`.

### 3. Configure LM Studio (for AI Chat)

- Download and run [LM Studio](https://lmstudio.ai/).
- Load the **Gemma 3 4B** model (`google/gemma-3-4b`).
- Start the local server. By default it runs on port `1234`.
- Update `_baseUrl` in `lib/services/ai_service.dart` to your machine's local IP:

```dart
final String _baseUrl = 'http://<YOUR_LOCAL_IP>:1234/v1/chat/completions';
```

### 4. Run the App

```bash
flutter run
```

---

## 🖥️ AI Server Setup (`ai_server/`)

The AI server handles incoming Twilio voice calls, transcribes them with Groq, performs LLM-based triage, and pushes the results to Firebase.

### Node.js Server (`server.js`)

#### 1. Install Dependencies

```bash
cd ai_server
npm install
```

#### 2. Configure Credentials

Open `server.js` and fill in the inline config section:

```js
const TWILIO_ACCOUNT_SID = 'YOUR_TWILIO_SID';
const TWILIO_AUTH_TOKEN  = 'YOUR_TWILIO_AUTH_TOKEN';
const GROQ_API_KEY       = 'YOUR_GROQ_API_KEY';
```

Place your Firebase service account JSON file as `medsync_credentials.json` in the `ai_server/` directory.

#### 3. Run the Server

```bash
node server.js
```

The server starts on **port 3000**. Expose it with [ngrok](https://ngrok.com/) or deploy to a cloud VM:

```bash
ngrok http 3000
```

Point your Twilio Phone Number's **Voice Webhook** to:
```
https://<your-ngrok-url>/voice_sos
```

> 📞 **MedSync SOS Hotline:** `+1 504 688 7165`
> Patients can call this number to record a voice emergency. The system will automatically transcribe, triage, and push the request to the doctor dashboard.

#### API Endpoints

| Method | Route | Description |
|--------|-------|-------------|
| `GET`  | `/health` | Health check |
| `POST` | `/voice_sos` | Twilio IVR entrypoint |
| `POST` | `/recording_complete` | Post-recording TwiML goodbye |
| `POST` | `/handle_recording` | Downloads audio, transcribes, triages, pushes to Firebase |
| `GET`  | `/debug/models` | Lists available Groq models |

---

## 🔐 Firebase Firestore Data Model

| Collection | Description |
|---|---|
| `users` | Patient & Doctor profiles (role, name, phone, specialization) |
| `appointments` | All bookings including voice-call-triggered ones |
| `slots` | Doctor/hospital time slots |
| `call_requests` | Raw voice SOS data (legacy) |
| `hospitals` | Hospital resource and slot configuration |

---

## 🧠 AI Triage Logic (Voice SOS Flow)

```
📞 Patient calls Twilio number
        │
        ▼
🎙️ Twilio records voice message
        │
        ▼
🔊 Groq Whisper STT transcribes audio
        │
        ▼
🧠 Groq LLaMA-3.3 LLM analyzes transcript
   → Extracts: type, urgency, location,
     blood group, symptoms, specialty
        │
        ▼
🔥 Structured data pushed to Firebase
   as an appointment (type: voice_call)
        │
        ▼
👨‍⚕️ Doctor sees emergency card on dashboard
```

---

## 📦 Flutter Key Dependencies

| Package | Purpose |
|---|---|
| `firebase_core`, `firebase_auth`, `cloud_firestore` | Firebase integration |
| `provider` | State management |
| `http` | REST API calls to local LM Studio |
| `google_fonts` | Custom typography |
| `intl` | Date/time formatting |
| `pdf`, `printing` | PDF report generation |
| `font_awesome_flutter` | Icon set |
| `uuid` | Unique ID generation |

---

## 🗺️ App Screens

| Screen | Role |
|---|---|
| `LoginScreen` / `SignupScreen` | Authentication |
| `PatientDashboardScreen` | Patient home with appointments & SOS |
| `DoctorDashboardScreen` | Doctor queue, voice SOS cards |
| `HospitalDashboardScreen` | Hospital management panel |
| `AiChatScreen` | General AI medical chat |
| `TriageChatScreen` | Multi-turn AI triage assistant |
| `SlotBookingScreen` | Book an appointment slot |
| `DoctorListScreen` | Browse doctors by specialty |
| `ProfileScreen` / `EditProfileScreen` | User profile management |
| `HipaaDataEntryScreen` | HIPAA-compliant data forms |
| `ComplianceStatusScreen` | Compliance dashboard |
| `DoctorReviewScreen` | AI-assisted doctor medical review |
| `ResourceManagementScreen` | Hospital resource tracking |
| `HospitalSlotManagementScreen` | Slot CRUD for hospitals |

---

## ⚠️ Security Notice

> **Important:** This repository contains hardcoded API keys and credentials for development/hackathon purposes. Before deploying to production, you **must**:
> - Move all secrets to environment variables or a secrets manager
> - Rotate all Twilio, Groq, and ngrok tokens
> - Set strict Firestore security rules
> - Enable Firebase App Check

---

## 🤝 Contributing

1. Fork the repository
2. Create your feature branch: `git checkout -b feature/your-feature`
3. Commit your changes: `git commit -m 'feat: add your feature'`
4. Push to the branch: `git push origin feature/your-feature`
5. Open a Pull Request

---

## 📄 License

This project is licensed under the **MIT License**. See the [LICENSE](LICENSE) file for details.

---

<div align="center">
  <b>Built with ❤️ for the Healthcare Hackathon</b><br/>
  <i>MedSync — Bridging the gap between patients and care.</i>
</div>
