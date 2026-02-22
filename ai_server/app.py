# ============================================================================== 
# Flask + Twilio + Qwen2-Audio Server (for Local Laptop)
# ==============================================================================

import subprocess
import os
import threading
import torch
import json
import librosa
import requests
from flask import Flask, request, jsonify, Response
from flask_cors import CORS
from pyngrok import ngrok
from transformers import AutoProcessor, Qwen2AudioForConditionalGeneration
import firebase_admin
from firebase_admin import credentials, firestore

# ---------------- CONFIGURATION ----------------
NGROK_AUTHTOKEN = os.environ.get('NGROK_AUTHTOKEN', 'YOUR_NGROK_AUTHTOKEN')
PORT = 5000

TWILIO_ACCOUNT_SID = os.environ.get('TWILIO_ACCOUNT_SID', 'YOUR_TWILIO_ACCOUNT_SID')
TWILIO_AUTH_TOKEN  = os.environ.get('TWILIO_AUTH_TOKEN',  'YOUR_TWILIO_AUTH_TOKEN')

# ---------------- INITIALIZE FIREBASE ----------------
# Use medsync_credentials.json for the NXTGEN project
FIREBASE_CRED_PATH = "medsync_credentials.json"

if not os.path.exists(FIREBASE_CRED_PATH):
    print(f"⚠️ Warning: {FIREBASE_CRED_PATH} not found. Server may fail to push data.")

if not firebase_admin._apps:
    cred = credentials.Certificate(FIREBASE_CRED_PATH)
    firebase_admin.initialize_app(cred)

db = firestore.client()
print("✅ Firebase Firestore initialized.")

# ---------------- LOAD Qwen2-Audio ----------------
print("⏳ Loading Qwen2-Audio-7B-Instruct model...")
processor = AutoProcessor.from_pretrained("Qwen/Qwen2-Audio-7B-Instruct", trust_remote_code=True)
model = Qwen2AudioForConditionalGeneration.from_pretrained(
    "Qwen/Qwen2-Audio-7B-Instruct",
    device_map="auto",
    trust_remote_code=True
).eval()
print("✅ Model loaded.")

# ---------------- FLASK APP ----------------
app = Flask(__name__)
CORS(app)

# Audio processing and Firebase functions (same as before)
def process_audio_to_json(audio_file_path):
    try:
        audio, sr = librosa.load(audio_file_path, sr=processor.sampling_rate)
        conversation = [
            {"role": "system", "content": "Extract 'type', 'urgency', 'bloodGroup', 'units', 'locationText' only."},
            {"role": "user", "content": [
                {"type": "audio", "audio_url": "file://" + audio_file_path},
                {"type": "text", "text": "What is the emergency?"}
            ]},
        ]
        text = processor.apply_chat_template(conversation, add_generation_prompt=True, tokenize=False)
        inputs = processor(text=text, audios=[audio], return_tensors="pt", padding=True)
        for k in inputs:
            if isinstance(inputs[k], torch.Tensor):
                inputs[k] = inputs[k].to(model.device)

        generate_ids = model.generate(**inputs, max_length=256)
        generate_ids = generate_ids[:, inputs.input_ids.size(1):]
        response_text = processor.batch_decode(generate_ids, skip_special_tokens=True, clean_up_tokenization_spaces=False)[0]

        start_index = response_text.find('{')
        end_index = response_text.rfind('}') + 1
        if start_index != -1 and end_index != -1:
            extracted_data = json.loads(response_text[start_index:end_index])
            extracted_data['description'] = "Transcription or summary from Qwen2-Audio."
            return extracted_data
        return {"error": "No valid JSON returned."}
    except Exception as e:
        return {"error": str(e)}

def push_to_firebase(data):
    try:
        doc_ref = db.collection('call_requests').document()
        doc_ref.set({
            'callerNumber': data.get('callerNumber', 'Unknown'),
            'transcript': data.get('description', 'Voice SOS - No description.'),
            'urgency': data.get('urgency', 'medium').lower(),
            'description': data.get('description', ''),
            'locationText': data.get('locationText', 'Unknown'),
            'bloodGroup': data.get('bloodGroup', ''),
            'units': data.get('units', 0),
            'status': 'open',
            'createdAt': firestore.SERVER_TIMESTAMP
        })
        print(f"✅ Data pushed to Firestore: {doc_ref.id}")
    except Exception as e:
        print(f"❌ Error pushing to Firestore: {e}")

# ---------------- FLASK ROUTES ----------------
@app.route('/voice_sos', methods=['POST'])
def voice_sos_endpoint():
    from twilio.twiml.voice_response import VoiceResponse, Record
    response = VoiceResponse()
    response.say("Welcome. Please state your emergency after the beep. Press star when finished.")
    response.record(
        action='/recording_complete',
        recording_status_callback='/handle_recording',
        finish_on_key='*'
    )
    return str(response)

@app.route('/recording_complete', methods=['POST'])
def recording_complete_endpoint():
    from twilio.twiml.voice_response import VoiceResponse
    response = VoiceResponse()
    response.say("Thank you. Your request is being processed. Goodbye.")
    response.hangup()
    return str(response)

@app.route('/handle_recording', methods=['POST'])
def handle_recording_endpoint():
    recording_url = request.form.get('RecordingUrl')
    if not recording_url:
        return "No RecordingUrl provided", 400
    audio_file_path = "/tmp/uploaded_audio.wav"
    try:
        headers = {'Authorization': f'Basic {requests.auth.HTTPBasicAuth(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN).auth}'}
        r = requests.get(f"{recording_url}.wav", headers=headers, stream=True)
        with open(audio_file_path, 'wb') as f:
            for chunk in r.iter_content(chunk_size=8192):
                f.write(chunk)
        data = process_audio_to_json(audio_file_path)
        if 'error' not in data:
            push_to_firebase(data)
    finally:
        if os.path.exists(audio_file_path):
            os.remove(audio_file_path)
    return "OK", 200

# ---------------- START FLASK + NGROK ----------------
if __name__ == "__main__":
    ngrok.set_auth_token(NGROK_AUTHTOKEN)
    public_url = ngrok.connect(PORT).public_url
    print("🚀 Server live! Public URL:", public_url)
    app.run(port=PORT, use_reloader=False)
