# Layerz against UniSat's RGB stack: results, night of 10–11 December 2026

Both sides on the public signet. Layerz side: iOS simulator, wallet17, RGB
testnet layer (rgb-sdk-rn beta.45). UniSat side: a node script built on their
own open-source library `@unisat/rgb-service` 2.2.0, unmodified, with their
real proxy (`~/z/_unisat/peer/`, see its README for what it simplifies). It is
their protocol code, not their app: the real extension still needs the manual
pass in `tasks/rgb-unisat-checklist.md`.

Assets: UXT (issued by Layerz, NIA, 8 decimals), UNI1 (issued by the UniSat
script, NIA, 2 decimals).

## Transfers

| #   | Case                                                               | Result                                                                               | Txid (signet)                                                      |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 1   | UniSat pays our request that names the asset and amount (2.5 UNI1) | ok                                                                                   | `6d3aeb47835b8327910734c4fcfac26d9285567b33d83ae6ca39cffeaf3baeab` |
| 2   | UniSat pays our default request (any asset, no amount): 10 UNI1    | ok                                                                                   | `bbc0656512672fa572832edd0cecea65e8c8f7c82a742023c24a8be873c7d332` |
| 3   | We pay UniSat's request with asset and amount (3 UNI1, going back) | ok                                                                                   | `b94deea9e2…` (accepted by UniSat)                                 |
| 4   | We pay UniSat's "any asset" blind request (5 UXT)                  | ok                                                                                   | `b464c65a511914790cf1abc340d01beb7b8e78e3108bee13b20ed6d34f7abc8e` |
| 5   | We pay UniSat's witness request (7 UXT)                            | ok after two fixes on our side; accepted by UniSat about 30 minutes late (see below) | `ea951d4945bf08aad99a72ce9fc85bd5798d32a0a044ac356a9bb769ae5f3e55` |
| 6   | Round trip: UniSat sends 1 UXT (received in 4) back to us          | ok                                                                                   | (accepted, shown as "+1 UXT")                                      |

Time from "consignment posted" to our wallet's answer: 12–18 seconds with our
Receive screen open. Each side used its own proxy for the requests it made
(ours `sandbox.rgb-proxy.utexo.com`, theirs `wallet-api-signet.unisat.space`),
so every transfer crossed proxies.

Reading each other's requests: their parser takes ours (blind, with and
without asset and amount); ours takes theirs, including the percent-encoded
proxy address, `assignment_name`, their amount encoding and the witness form
with `rid_nonce`. The extension's engine is covered by the e2e test
`ext/src/tests/e2e/rgb-unisat-format.spec.ts` (spelling only, no transfer).

## Bugs found on our side (all fixed in this branch)

1. **Bridged assets were not listed.** USDT on Bitcoin is a BFA asset; the
   asset list read only NIA, CFA, IFA and UDA. It would not have shown at all.
2. **Paying a witness request failed** with "missing witness data for a
   witness recipient". The sender has to say how many sats go into the output
   it creates; we never did. Every witness request was unpayable from Layerz.
3. **A send failed with InsufficientAllocationSlots** after a few receives.
   The retry now creates outputs itself. The top-up used `upTo`, which counts
   outputs reserved by open receive requests as available and creates nothing.
4. **Each visit to Receive reserved another output for 24 hours.** This came
   with the one-step Receive screen from the day before. The screen now gets
   the still-open default request back instead of making a new one.
5. **"Sent" was shown before the transaction was on the network.** The engine
   publishes it only when a later refresh sees the receiver's answer. In case 4
   the transaction was not in the mempool while our success screen was up, and
   appeared only after going back to the home screen. The wallet now keeps
   refreshing after a send until the transfer leaves the waiting state. The
   screen text still says success right away: see "Open" below.
6. **No bitcoin for the fee** surfaced as the engine's "InsufficientBitcoins".
   Now a plain sentence.

## Open

- Case 5 arrived late, and not because of the witness form (ids, `rid_nonce`,
  `pk` and encryption all matched). The 7 UXT we sent included the 1 UXT UniSat
  had just returned to us, in a transaction with no confirmation yet. UniSat
  accepts an unconfirmed last transaction but not an unconfirmed one further
  back in the asset's history: it puts the transfer aside and looks again after
  5 minutes, 30 minutes, 2 hours. No refusal, no message to the sender. Our
  wallet meanwhile showed success. Spending an asset received minutes ago
  towards a UniSat user can therefore sit for a long time. To decide: make our
  wallet wait for one confirmation before incoming assets can be spent.
- Checked on the final build: two visits to Receive in a row show the same request (fix 4).
- The success screen after a send should say "waiting for the receiver" until
  the transaction is broadcast, and the history row "Pending" should tell the
  two states apart. UniSat shows this state explicitly.
- UniSat's script treats what it receives as pending until one confirmation;
  our wallet let us spend UNI1 received minutes before (unconfirmed). Check
  which behaviour we want for USDT.
- UniSat refuses to send a BFA asset to a request without `pk=` (the receiver's
  proxy key). Ours carry it. It also treats a request without `enc=` as
  "encryption required"; transfers worked, so our engine handles their
  encrypted consignments.
- Not tested: UniSat paying a witness request of ours (our wallet only makes
  one when it has no free output), BFA assets (nobody can issue one on signet
  but the bridge), the real UniSat app and extension.

## Videos

`~/Desktop/rgb-test-videos/`: see `README-2026-12-11.md` there.
