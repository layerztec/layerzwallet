# Manual check: Layerz against the real UniSat wallet (signet)

UniSat test window: 10–17 December 2026. Both wallets use the public signet.
Their guide: https://docs.unisat.io/misc/articles/test-rgb-on-bitcoin-signet

Every payment request works once and expires in 24 hours, so make a fresh one
for each step. Write the result and the txid next to each step.

## Setup (once)

1. UniSat extension v1.9.0 or later (or the Android app on the emulator
   `claude_lz_chain`, already installed). Create a wallet with a throwaway seed.
2. Network selector: Bitcoin Signet. Assets, RGB, "Enable RGB".
3. Copy the UniSat BTC address. Send it 20 000 sats of signet BTC from Layerz
   (`rgb_testnet` layer, Send, paste the address) or from a signet faucet.
4. Layerz: test networks on, layer `Rgb_testnet`. The iOS simulator wallet
   (wallet17) holds signet BTC and the test asset UXT (1000, 8 decimals, NIA).

## A. UniSat issues, Layerz receives

| #   | Step                                                                                                                                         | Expect                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | UniSat: signet.unisat.io, RGB tool, issue a test asset (say `UNI1`, precision 2, amount 100000).                                             | Asset appears in UniSat with the full balance.                                                                                                                                             |
| A2  | Layerz: Receive, "Receive RGB asset". Copy the request as it opens (any asset, no amount). UniSat: RGB, Send, pick `UNI1`, paste, amount 10. | UniSat accepts the request. If it asks about an unknown proxy (`sandbox.rgb-proxy.utexo.com`), allow it and note that it asked. Layerz shows "Received" with 10 UNI1 within a few minutes. |
| A3  | Layerz: Receive, "Set amount", choose `UNI1`, amount 2.5, "Update request". Pay it from UniSat.                                              | UniSat fills asset and amount by itself and does not let them be changed. Layerz balance grows by 2.5.                                                                                     |

## B. Layerz sends, UniSat receives

| #   | Step                                                                                                           | Expect                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | UniSat: RGB, Receive, "Create RGB Invoice", "Any RGB asset". Layerz: Send, paste, pick UXT, amount 5, confirm. | Layerz reads the request (their proxy address is percent-encoded). Fee line shows "≈". UniSat shows the incoming transfer; if it asks to accept, accept. |
| B2  | UniSat: request for `UNI1` specifically (the asset received in A2). Layerz pays 1.                             | Round trip: an asset issued by UniSat comes back to it.                                                                                                  |
| B3  | UniSat: request with an amount, if the screen offers it. Layerz pays.                                          | Layerz skips the amount screen and goes straight to confirm.                                                                                             |

## C. Things that should fail cleanly

| #   | Step                                                                                                     | Expect                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Paste a UniSat request into Layerz after it expired (or reuse one already paid).                         | Clear error, no transaction.                                                                                                       |
| C2  | Layerz: Issue an asset, try to send it to UniSat only if the Issue screen made something other than NIA. | UniSat supports NIA and BFA only; a refusal here is their limit, not a bug.                                                        |
| C3  | Start a send in UniSat to a Layerz request, then close Layerz for 10 minutes.                            | UniSat waits for the receiver before it broadcasts. Open Layerz: the transfer completes. Note how UniSat showed the waiting state. |

## What to write down

- Any request one wallet made that the other refused, with the full request text.
- How long each transfer took to show as received on the other side.
- Every place where UniSat's screen was clearer than ours (or the other way).
- Whether UniSat listed UXT under its real name and precision after B1.
