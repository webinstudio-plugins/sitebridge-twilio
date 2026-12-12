# SiteBridge 2.0 verification report

**2026-12-13 KST** · [Live demo](https://webinstudio-plugins.github.io/sitebridge-twilio/) · [Application commit `82d7a80`](https://github.com/webinstudio-plugins/sitebridge-twilio/commit/82d7a80bd3166135cd3abb9e34aa694aab1dd711) · [Successful deployment](https://github.com/webinstudio-plugins/sitebridge-twilio/actions/runs/48989080817)

GitHub Pages returned **HTTP 200**. At 15:04 UTC on December 12, Chromium verified all **20 deployed files** against `docs/` by SHA-256. The same 242,138 bytes matched `public/`. The four-turn public walkthrough exercised seven tool calls, matched the interrupt prefix, verified an exported packet and detected an edited copy.

## Verification results

| Check | Result |
| --- | --- |
| `npm test` on Node 24.22.1 | 180/180 passed in 53.33 s, zero skipped |
| Node 22.24.0, matching the Docker major version | 180/180 passed in 51.00 s, zero skipped |
| Test inventory | 45 protocol, 37 dispatch, 30 audit and injection, 25 server, 24 browser, 13 compatibility, 6 parity and packaging |
| Chromium 159.0.8154.58 | 7 viewport sizes from 320×640 to 1440×900. Zero console errors, uncaught exceptions, failed loads or detected control overlaps |
| Published scenarios | Arc flash at 1440×900, gas main at 1280×800 and tower crane at 390×844 all passed crew routing, confirmation, arrival and sealed export |
| Production-only install | 1 dependency (`ws`). Health and signed TwiML returned 200. Unsigned webhook and unauthenticated state returned 403. A signed local relay streamed 32 text frames |
| Release hygiene | `npm audit` found 0 vulnerabilities. Tracked-file checks found 0 forbidden media, private environment files or detected credentials |

## Interruption timing

`npm run measure:relay` sends 100 mid-stream interruptions per runtime over a signed local relay with an authenticated operator socket. **200/200** repaired transcripts matched the reported prefix. Both runs then released E-04, assigned H-02 and left shutoff pending.

| Runtime | Session repair p50 / p95 | Interrupt send to operator event p50 / p95 |
| --- | --- | --- |
| Node 22.24.0 | 0.402 / 0.963 ms | 2.899 / 5.689 ms |
| Node 24.22.1 | 0.429 / 1.209 ms | 2.585 / 4.845 ms |

These CPU-only loopback measurements exclude carrier, speech recognition, synthesis and acoustic latency.

## Scope and evidence

The browser simulator and Node server share the relay and four dispatch functions. All field actions are simulated board records. SHA-256 checks integrity only. State is in memory. Docker was unavailable. The Render and Fly descriptors were parsed and checked locally. Only Pages was deployed. No paid Twilio call or hosted model was used.

**1440×900 captures** · [Command board](assets/01_ops_command_board.png) · [Interruption repair](assets/02_barge_in_interruption_repair.png) · [Wire inspector](assets/03_protocol_wire_inspector.png) · [After-action packet](assets/04_after_action_audit_packet.png)
