# SiteBridge 2.0

**Field incident command by voice** · Twilio Voice AI Hackathon · Track 1 · The Voice AI Agent

[Open the interactive demo](https://webinstudio-plugins.github.io/sitebridge-twilio/) · [Interruption repair](assets/02_barge_in_interruption_repair.png) · [Wire inspector](assets/03_protocol_wire_inspector.png) · [Audit packet](assets/04_after_action_audit_packet.png)

A caller reports an arc flash. Halfway through the dispatch readback, the caller says “Stop — skip Unit 4. There’s live 13 kV arcing. Send Hazmat and request a utility shutoff now!” SiteBridge cuts the reply, shows exactly what the caller heard, releases the first unit and assigns Hazmat. The shutoff request stays pending until a separate confirmation.

![SiteBridge command board with incident perimeter, crew routes, voice transcript and DTMF keypad](assets/01_ops_command_board.png)

## Try it in a minute

1. [Open the demo](https://webinstudio-plugins.github.io/sitebridge-twilio/). The **Browser Simulator Mode** badge identifies the static build. The substation call starts automatically, with playback muted.
2. Click **Trigger mid-sentence barge-in** or press **B**. If the agent is idle, SiteBridge replays its last instruction first. Typing or speaking during a response also cuts the stream.
3. Open **Interruption repaired** to compare the retained prefix, buffered text and unsent words. Follow the link to the **Wire inspector** to inspect the corresponding JSON. Pause the display, filter by direction or search the frames. The call keeps running.
4. Return to **Command board**. Observe E-04 become available and H-02 take the assignment. Press **#** or submit “confirm shutoff” as a new turn. Use **1** to request an incident commander and seal the handoff.
5. Open **After-action** and choose **View sealed handoff**. Export JSON, verify that file locally, copy Markdown or print the report. Change a value in a copy of the JSON and verify it again to see the integrity check fail.

Try the **Gas main** scenario near Westport School or the **Tower crane** load shift at East Channel Bridge. The call selector preserves earlier scenarios within the tab. End a call and choose **New call** for a blank line. Click crew IDs or map markers to inspect routes, zoom, drag or expand the map.

| Key | Operation |
| --- | --- |
| `1` | Raise the incident to P0, request the incident commander and seal a snapshot |
| `2` | Repeat the last retained instruction without running its tools again |
| `3` | Check in the next approaching crew and stop the first-arrival SLA clock |
| `#` | Confirm the current call’s pending shutoff or lockout request |
| `0` | Request a human supervisor and end the relay. The server can optionally transfer the call to a fixed number |

The browser’s optional microphone uses `SpeechRecognition` where supported. Recognition may use the browser vendor’s service. **Audio on** uses `speechSynthesis`. The text field and keypad work without microphone permission, speech APIs or an audio device. Use fictional data.

> **Operational boundary**
>
> This is a demonstration. Both modes use a fictional Port Mason grid, simulated crew positions and board-only dispatch, escalation and isolation records. SiteBridge has no utility controls or emergency-service integration. A confirmed request records intent. Physical isolation remains unverified. Use local emergency services in a real emergency.

## Two runtimes, one relay

| | Browser Simulator Mode | Live Twilio ConversationRelay Server |
| --- | --- | --- |
| Entry point | [GitHub Pages](https://webinstudio-plugins.github.io/sitebridge-twilio/) or `/?mode=simulator` on Node | `/` on the Node host |
| Transport | In-memory JSON frames generated in the tab | Signed Twilio webhook and WebSocket, plus a read-only operator WebSocket |
| Voice | Browser speech APIs or text and visual playback | Twilio speech recognition and synthesis over a real phone call when configured |
| State | In memory in one tab, cleared on reload | In memory in one Node process, shared across operators |
| Credentials | None | Private server environment only |

The server imports [the same session](public/conversation-relay.mjs), [frame validation](public/protocol.mjs), [dispatch tools](public/dispatcher.mjs), [store](public/incident-store.mjs) and [audit code](public/handoff.mjs) used by the browser. The Node HTTP handler sets the runtime and access attributes on the served HTML. The files under `docs/` are byte-for-byte copies of `public/`. The static demo makes no application API requests or WebSocket connections. It needs only a static HTTPS host, including for Web Crypto.

### What happens on the wire

- Twilio sends `setup`, `prompt`, `interrupt`, `dtmf` and `error`. Only a final `prompt` can dispatch. Frames have size, type and field checks. Unknown commands, binary payloads and conflicting turn markers are rejected.
- Outbound speech follows Twilio’s [WebSocket message contract](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages). Each token uses `{"type":"text","token":" Hazmat","last":false}` with spaces preserved. The final chunk carries `"last":true`. The inspector groups these as tokens. An application-initiated `end` may carry a JSON string in `handoffData`.
- On `interrupt`, the session aborts generation and timers, rolls back the draft or most recent completed assistant entry, and keeps the exact `utteranceUntilInterrupt` prefix in both the transcript and model history. A mismatched boundary retains only the common transmitted prefix. Late interruptions after `last` are supported because playback can still be buffered.
- **First token** measures final-input receipt to first text send. **Cut latency** measures local interruption receipt through cancellation and history repair with a monotonic clock. Twilio’s `durationUntilInterruptMs` is a separate playback duration. These measurements exclude network transit and acoustic playback. Muted simulation uses a visual playhead two words behind delivery. Audio mode uses available speech boundaries.
- The wire inspector keeps the last 1,200 frames across calls. The live feed redacts sensitive setup fields. The call record omits discarded speculative speech. The wire inspector and operator board still contain sensitive caller text.

### Dispatch policy

The shared, deterministic router validates all four function schemas and binds operations to the current call. Caller speech is data. It is never evaluated as code or interpreted as a JSON tool envelope. Suspicious instructions are declined. Optional hosted models have no access to the four mutation tools.

| Function | Effect on the operations board |
| --- | --- |
| `classify_and_create_incident` | Classifies the hazard and sector. P0, P1 and P2 use 8, 15 and 30 minute first-arrival targets. Corrections cannot lower urgency. |
| `dispatch_field_crew` | Reserves a qualified Electrical, Hazmat, Structural or Medical unit. The estimate combines route length, speed, readiness and river-crossing delay. Busy units cannot be double-booked. |
| `trigger_utility_shutoff_or_lockout` | Stages a request for 90 seconds. Only a later matching “confirm shutoff” or “confirm lockout” utterance, or DTMF `#` on the same line, can confirm. Denial, scope change, expiry or disconnect withdraws a pending request. |
| `escalate_and_seal_handoff` | Records the target and takes an independent snapshot of the incident, tools, timeline, call, transcript and telemetry. |

After a call ends, its units remain reserved until the operator reviews **Close incident** and confirms release. A stale version or live line blocks operator closure. The legacy `9` hold acknowledgement has no isolation authority.

### Audit format

`integrity.checksum` is a **SHA-256 integrity checksum**. Anyone with the JSON can recompute it. It cannot establish authorship and provides no digital signature. Keep a trusted copy separately if you need to detect replacement of both the payload and digest.

[The canonicalizer](public/handoff.mjs) removes the top-level `integrity` field for verification, sorts object keys recursively by UTF-16 code units, preserves array order, serializes finite JSON values with ECMAScript conventions, and hashes UTF-8 bytes to lowercase hexadecimal. A fresh report includes its generation time. A sealed handoff retains its own timestamp and telemetry while the incident evolves.

```sh
node --input-type=module -e "import fs from 'node:fs'; import {verifyHandoff} from './public/handoff.mjs'; const ok=await verifyHandoff(JSON.parse(fs.readFileSync(process.argv[1],'utf8'))); console.log(ok?'MATCH':'MISMATCH'); process.exitCode=ok?0:1" ./handoff.json
```

## Run locally

Use Node.js 22 or newer. The lockfile pins the only production dependency, `ws`. No GPU or hosted model key is required to run the application.

```sh
npm ci
npm start
```

- [Live server board](http://127.0.0.1:8787/) starts empty. [Health](http://127.0.0.1:8787/api/health) reports the build and connection readiness.
- [Browser simulator](http://127.0.0.1:8787/?mode=simulator) runs all three scenarios without credentials.
- To test unsigned webhook fixtures, copy [.env.example](.env.example) to a private `.env`, set `SKIP_TWILIO_SIGNATURE=true` and restart. This exception requires a non-production loopback peer and host, no external domain and no forwarded traffic. Unsigned Twilio requests are denied by default. The tests run their own isolated local servers.

### Verify or modify the mirror

```sh
npm run sync
npm run check:mirror
npm test
npm run test:browser
npm run measure:relay
npm run screenshots
npm audit
```

Use `npm run measure:relay` for 100 signed loopback interruption trials on one call. It measures local cancellation and repair separately from delivery to the operator socket. After publishing, `npm run verify:pages` checks the public URL, compares every deployed file with `docs/` and exercises the browser workflow through export.

Edit `public/` first. `npm run sync` copies the approved files and checks for unexpected mirror content. GitHub Pages publishes `main /docs`. A plain static server can serve the same directory at a project subpath.

Browser tests and screenshots run headless with GPU acceleration disabled. Install Chrome, Chromium or Edge, or set `CHROME_PATH` to an installed Chromium executable. The test suite checks the Twilio reference signature vector, real loopback sockets, interrupt races, per-call isolation gates, command injection, canonical checksums, tampering, byte parity and seven viewport sizes from 320×640 to 1440×900. It also fails on browser console errors, uncaught exceptions, failed loads and unexpected static-demo backend requests.

## Connect Twilio

1. Complete [ConversationRelay onboarding](https://www.twilio.com/docs/voice/conversationrelay/onboarding) and choose a voice-capable Twilio number. Route public HTTPS and WSS traffic to the same Node instance. Preserve the original path, encoded query and `X-Twilio-Signature` header.
2. Set `PUBLIC_DOMAIN` to the public HTTPS hostname without a path, plus `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` and a long random `OPS_ACCESS_TOKEN` in the deployment secret store. Keep `SKIP_TWILIO_SIGNATURE` off. Render and Fly can supply the default hostname automatically.
3. In the number’s voice configuration, set **A call comes in** to **Webhook** with HTTP POST to `https://YOUR-HOST/twiml`. The application returns [ConversationRelay TwiML](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay) with interruption and DTMF detection enabled.
4. Open the host, unlock **Live Twilio ConversationRelay Server** and place a permitted test call to the configured number. The server verifies [Twilio HMAC-SHA1 signatures](https://www.twilio.com/docs/usage/security) on the webhook and relay upgrade. A configured account ID must match the setup frame.
5. Optional supervisor transfer requires `TWILIO_SUPERVISOR_NUMBER` in E.164 format. A signed callback can dial that one configured destination once following a human-supervisor request. Without it, `0` records a board request and ends the relay. Twilio calls, transfers and ConversationRelay usage can incur charges.

### Server interface

| Endpoint | Access and purpose |
| --- | --- |
| `GET /health`, `GET /api/health` | Public readiness and version |
| `GET /twiml`, `POST /twiml` | Signed Voice webhook with URL and form validation |
| `WS /ws/conversation-relay` | Signed Twilio session. `/ws` retains v1 compatibility for omitted final markers |
| `POST /twiml/handoff` | Signed Connect callback for optional supervisor dialing |
| `POST /api/ops/login` | Same-origin passcode login, eight-hour HTTP-only SameSite cookie, Secure outside local development |
| `WS /ws/ops` | Authenticated, read-only `SNAPSHOT`, `EVENT` and `WIRE` messages |
| `GET /api/state` | Operator snapshot, active calls, crews, incidents and recent events |
| `GET /api/handoff` | Operator JSON export. Use `?incidentId=INC-104` and add `&sealed=1` for a sealed handoff |
| `POST /api/incidents/:id/resolve` | Operator-only closure of an ended line with matching `callSid` and `updatedAt` |
| `POST /api/call` | Operator-only outbound dialer with E.164 validation, destination prefixes, request budgets and duration cap |

The operator API and feed also accept `Authorization: Bearer` with the operator token. Never put credentials in URLs. A loopback development board is accessible locally without a token until one is configured. Outside local development, missing operator credentials disable board access. Set `OUTBOUND_CALL_SECRET` for a separate dialing passcode and restrict `OUTBOUND_ALLOWED_PREFIXES`. The default dialer budgets are three requests per peer IP per hour, twenty per rolling day and 300 seconds per call. Use a zero daily budget to disable outbound dialing. The separate optional supervisor transfer uses its own fixed destination.

### Optional model assistance

For read-only follow-up questions, configure one provider on Node. The resolver checks `LLM_API_KEY` with `LLM_BASE_URL` for an OpenAI-compatible service first, followed by `OPENAI_API_KEY` or `GEMINI_API_KEY`. `LLM_MODEL` overrides the model. The hosted helper can stream speech and look up a runbook title and contact. Operational routing and confirmations always stay in the shared dispatcher. With no key the same local routing and scripted prompts remain available.

A configured provider may receive recent sanitized call text. Review privacy, consent and retention requirements before using this option with real callers. No secrets are needed on Pages.

## Deployment

Use **one process and one replica**. The Node server reads `PORT` and defaults to 8787. HTTPS termination must support both WebSocket paths. Configure private secrets on the host and allow only trusted operators to reach the board and dialer.

- **Docker** · The [Dockerfile](Dockerfile) uses Node 22 Alpine, installs production dependencies, runs as the unprivileged `node` user and checks `/api/health`. Run `docker build -t sitebridge:2 .` then `docker run --rm -p 127.0.0.1:8787:8787 --env-file .env sitebridge:2` behind your HTTPS proxy.
- **Render** · [Deploy the Blueprint](https://render.com/deploy?repo=https://github.com/webinstudio-plugins/sitebridge-twilio) from [render.yaml](render.yaml). It generates an operator secret. Retrieve it privately from the service environment. The [free instance](https://render.com/docs/free) sleeps when idle, so use an always-on instance for incoming calls that cannot tolerate a cold start. [Blueprint settings](https://render.com/docs/blueprint-spec)
- **Fly.io** · Use [fly.toml](fly.toml) with an available app name. Create the app, provision secrets privately, and run `fly deploy --ha=false -a YOUR-APP` with the matching app name. The [service configuration](https://fly.io/docs/reference/configuration/) keeps one Machine running and forces HTTPS. The server can infer the host from [`FLY_APP_NAME`](https://fly.io/docs/machines/runtime-environment/).

The local simulator runs without paid infrastructure. Hosting, model and carrier costs depend on the chosen services. Only the static mirror is published to GitHub Pages.

### Data lifecycle and limits

The Node board keeps up to 100 completed calls in process memory. The operator snapshot shows the most recent ten and any older lines still holding units. Incidents and their latest seals persist in memory until restart. Export needed evidence before restarting. The static mirror resets on reload. Recent wire data, transcripts and diagnostic events can contain personal information. The downloadable packet omits setup data and discarded speech, and masks common email, E.164 phone and account-identifier patterns. Review it before sharing.

The deterministic classifier supports English phrases and four fictional sectors. Real deployments need organization-specific authorization, durable storage, monitoring, privacy controls and approved field systems. The SVG routes, perimeter and SLA assumptions illustrate how the command board responds to changing calls.

[MIT license](LICENSE) · Bundled [Inter](public/fonts/inter-license.txt) and [IBM Plex Mono](public/fonts/plex-mono-license.txt) fonts use the SIL Open Font License.
