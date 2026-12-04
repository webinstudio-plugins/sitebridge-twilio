# SiteBridge — Real-Time Hands-Free Field Incident & Dispatch Voice Coordinator

**SiteBridge** is a real-time, voice-first incident command and field dispatch hotline built for **Twilio Voice AI Hackathon (Track 1: The Voice AI Agent)** using **Twilio Conversation Relay**, bidirectional token streaming, low-latency barge-in interruption repair, DTMF priority shortcuts, structured function calling, and a live WebSocket-synchronized Operations Command Board.

> **Built for:** Twilio Voice AI Hackathon (`Track 1: The Voice AI Agent`)  
> **License:** MIT

---

## Why SiteBridge?

When a field engineer is climbing a substation cabinet, troubleshooting an optical fiber vault, or responding to a midnight production outage, **they cannot type into Slack, PagerDuty, or a ticketing portal — and they certainly cannot fight a robotic IVR phone tree.**

SiteBridge turns a single **Twilio Conversation Relay** phone number into a calm, interruptible voice incident commander:

1. **Native Twilio Conversation Relay (`/twiml` + `/ws`)**
   - Returns `<Connect><ConversationRelay url="wss://.../ws" interruptible="true" dtmfDetection="true" /></Connect>`.
   - Streams voice-sanitized natural speech tokens (`type: "text"`, `last: false` → `last: true`), automatically expanding codes like `SEV-1` into `"severity one"` and stripping Markdown symbols so TTS sounds natural.
2. **True Barge-In Interruption Repair (`AbortController`)**
   - When a caller interrupts mid-sentence (`type: "interrupt"`), SiteBridge immediately aborts the active LLM/speech stream, truncates assistant conversation history at the exact `utteranceUntilInterrupt` boundary, and logs the barge-in telemetry live on the Operations Command Board.
3. **Structured Real-Time Function Calling (`5` Dispatch Tools)**
   - `log_incident` — Logs `SEV-1`/`SEV-2`/`SEV-3` incidents directly onto the live command board.
   - `lookup_runbook` — Reads verified safety warnings and step-by-step field procedures (`RB-PWR-01`, `RB-NET-02`, `RB-HVAC-03`, `RB-API-04`).
   - `update_incident` — Updates status (`OPEN` → `INVESTIGATING` → `MITIGATED` → `RESOLVED`) and appends timestamped field notes.
   - `dispatch_escalation` — Pages the matched on-call specialist (`Dana Park`, `Samira Haddad`, `Carlos Mendez`, `Elena Rostova`).
   - `list_active_incidents` — Reads active incidents hands-free.
4. **DTMF Priority Shortcuts + Live Ops Board Sync (`/ws/ops`)**
   - Pressing `1` on the phone keypad triggers an immediate priority escalation page; pressing `0` reads out the active incident board.
   - Every spoken utterance, tool execution, barge-in event, and escalation streams instantaneously over `/ws/ops` to the synchronized **SiteBridge Operations Command Console**.
5. **Judge-Friendly Testing (Live Phone + Outbound Trigger + In-Browser Relay Simulator)**
   - Supports inbound calls to a Twilio phone number, outbound demo calls via `POST /api/call`, AND a live in-browser **Twilio Conversation Relay WebSocket Simulator** speaking the exact `/ws` protocol with Web Speech microphone/TTS and 1-click barge-in interruption.

---

## Architecture

```text
+------------------------------+       PSTN / SIP Voice       +---------------------------------+
| Field Technician / Judge     | <==========================> | Twilio Voice + ConversationRelay |
| (Phone Call or Web Simulator)|                              | (STT, TTS, Barge-In, DTMF)      |
+------------------------------+                              +----------------+----------------+
                                                                               |
                                            POST /twiml (TwiML XML)            | WSS /ws (setup, prompt,
                                            POST /api/call (Outbound)          |          interrupt, dtmf, text)
                                                                               v
+-----------------------------------------------------------------------------------------------+
|  SiteBridge Node.js Server (server/index.mjs · server/conversation-relay.mjs)                 |
|  - AbortController stream cancellation & utteranceUntilInterrupt history repair               |
|  - Pluggable OpenAI-compatible LLM tool caller + zero-key deterministic field dispatcher      |
|  - Incident, Runbook & On-Call Roster Store (server/incident-store.mjs)                       |
+----------------------------------------------+------------------------------------------------+
                                               | WSS /ws/ops (real-time snapshots & events)
                                               v
+-----------------------------------------------------------------------------------------------+
|  SiteBridge Operations Command Console (public/)                                              |
|  - Live Incident Ledger, Runbook & Roster Rail, Protocol Frame Trace, Outbound Call Trigger   |
+-----------------------------------------------------------------------------------------------+
```

---

## Quick Start & Verification

```bash
npm install
npm test        # Runs full E2E Twilio Conversation Relay lifecycle & barge-in tests (3/3 passing)
cp .env.example .env
npm start       # Starts server on http://127.0.0.1:8787
```

### Connecting to a Live Twilio Phone Number
1. Expose your server over HTTPS (e.g., Render, Fly.io, Railway, or `cloudflared tunnel --url http://127.0.0.1:8787`).
2. Set `PUBLIC_DOMAIN`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, and optional `OPENAI_API_KEY` in `.env`.
3. In Twilio Console → Phone Numbers → Voice Configuration, set **"A call comes in"** webhook to `https://<YOUR_DOMAIN>/twiml` (`HTTP POST`).
4. Dial your Twilio number — or enter any verified phone number in the Command Console's **Outbound Demo Call** trigger — and watch live voice triage update the incident board in real time.
