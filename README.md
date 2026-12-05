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
   - `dispatch_escalation` records a page for the matched specialist on the board. External SMS and pager delivery require a separate integration.
   - `list_active_incidents` — Reads active incidents hands-free.
4. **DTMF Priority Shortcuts + Live Ops Board Sync (`/ws/ops`)**
   - Press `1` to record a priority escalation, `0` to hear the active board, or `9` to confirm a safety hold on the call's selected incident.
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
npm ci
npm test
cp .env.example .env
npm start       # Starts server on http://127.0.0.1:8787
```

Use Node 22 or later. In PowerShell use `Copy-Item .env.example .env`. The server loads this file at startup. Start a simulated call and select a field scenario. Interrupt the reply, press **9** to confirm the hold, end the call, and export its handoff from the incident ledger.

### Voice models

| Provider, in selection order | Environment | Default model |
| --- | --- | --- |
| Custom OpenAI-compatible API | `LLM_API_KEY` and `LLM_BASE_URL` | `gpt-4o-mini` |
| OpenAI | `OPENAI_API_KEY` | `gpt-4o-mini` |
| Gemini | `GEMINI_API_KEY` | `gemini-2.5-flash` |
| Deterministic field dispatcher | Leave all keys empty | Local rules |

`LLM_MODEL` overrides the default. The custom URL accepts an API root or full chat completions endpoint. Existing OpenAI configurations using `LLM_BASE_URL` still work. Hosted providers stream tool calls and speech. [Google's OpenAI compatibility documentation](https://ai.google.dev/gemini-api/docs/openai)

### Render

[Deploy to Render](https://render.com/deploy?repo=https://github.com/webinstudio-plugins/sitebridge-twilio)

1. Use the deploy link once this revision is on GitHub, or select **New → Blueprint** and choose a repository and branch containing this revision. Apply the root `render.yaml`. The single Docker instance serves HTTP and both WebSocket paths on one port.
2. Open the assigned HTTPS URL and check `/api/health`. The Blueprint uses the free plan, which sleeps when idle. Choose an always-on instance for unattended inbound calls.
3. In **Environment**, set the Twilio variables below and optionally one model key. Save and redeploy. Render supplies the public hostname automatically. For a custom domain, set `PUBLIC_DOMAIN` to its hostname. [Render Blueprint reference](https://render.com/docs/blueprint-spec)

### Fly.io

Install the Fly CLI and run `fly auth login`. Replace `YOUR-APP` with a globally unique app name and substitute your actual credentials and phone number.

```sh
fly apps create YOUR-APP
fly secrets set --stage -a YOUR-APP PUBLIC_DOMAIN=YOUR-APP.fly.dev TWILIO_ACCOUNT_SID=YOUR-SID TWILIO_AUTH_TOKEN=YOUR-TOKEN TWILIO_PHONE_NUMBER=+15551234567
fly deploy -a YOUR-APP --ha=false
fly checks list -a YOUR-APP
```

Open `https://YOUR-APP.fly.dev/api/health`. The configuration keeps one Machine running for incoming calls. Optionally set a model key with `fly secrets set -a YOUR-APP GEMINI_API_KEY=YOUR-KEY`. [Fly service configuration](https://fly.io/docs/reference/configuration/)

To run the same image locally, use `docker build -t sitebridge .` followed by `docker run --rm --env-file .env -p 8787:8787 sitebridge`.

### Connect a live Twilio number

1. In Twilio Console, open **Voice → Settings → Privacy & Security** (legacy Console: **Voice → Settings → General**). Accept the predictive and generative AI/ML addendum and save. Use a Voice-capable number. [Twilio ConversationRelay onboarding](https://www.twilio.com/docs/voice/conversationrelay/onboarding)
2. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_PHONE_NUMBER` (E.164) on the server. Use the account that owns the number. Set `PUBLIC_DOMAIN` to the exact public webhook hostname unless using the default Render hostname. Keep `SKIP_TWILIO_SIGNATURE=false`.
3. Open **Phone Numbers → Manage → Active numbers**, select the number, and under **Voice Configuration → A call comes in** choose **Webhook**, enter `https://YOUR-HOST/twiml`, choose **HTTP POST**, and save. Expose HTTPS and allow WebSocket upgrades to `/ws`. SiteBridge verifies the signature against the public URL, original query string, and decoded form parameters. [Twilio request validation](https://www.twilio.com/docs/usage/security)
4. Check that `/api/health` reports `twilioConfigured: true`. Dial the number, report an incident, press **0**, then hang up and open the handoff. For outbound testing, use a verified destination on trial accounts.

### Operations and data retention

- `GET /health` and `GET /api/health` report service version, uptime, live calls and provider configuration. An unsigned request to a protected `/twiml` returns 403. Local development without a token and the browser simulator work out of the box.
- `GET /api/state` and `/ws/ops` expose board-wide telemetry and per-call metrics. TTFT measures turn receipt through the first outgoing speech token. Barge-in abort measures interrupt receipt through cancellation and history repair. Both use a monotonic clock and report fractional milliseconds.
- `GET /api/handoff` returns JSON with a `markdown` field. It includes board incidents, recorded dispatches, runbook references, telemetry, and transcripts for active calls and the last 100 completed calls. Export strips markup from transcripts and redacts email addresses and international phone numbers. The board and report are process-local. Run one instance and export before restarting it.
- Treat the board, simulator, report and outbound dialer as trusted-operator surfaces. Restrict them at your ingress before using real incident data or enabling billable calls on a public deployment. The public Twilio webhook needs HTTPS access to `/twiml` and Twilio needs WSS access to `/ws`.
