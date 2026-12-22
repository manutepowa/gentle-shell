# Cycle session profiles from the keyboard
Gentle Shell · local/keymaps · base 40ce6a14acbe19b19f3967d78297e8ab9567acea

## Specs
- S1: "alt+ñ siguiente" — next saved model profile in this session.
- S2: "alt+shift+ñ anterior." — previous saved model profile in this session.

## Tasks
- T1 | S1–S2 | gentle-ai-worker + parent | done | a1f9d75f8 | Risk: item 3 (shared keymaps and keyboard dispatch)

## Log
- L1: "tiene gentle-shell atajo para cambiar de perfil rápidamente?? algo así como alt+] ???"
- L2: "y se podría crear en la rama local keymaps?"
- L3: "que sea alt+ñ siguiente, y alt+shift+ñ anterior.
dale"
- L4: Pi's matchesKey rejected both shortcuts in legacy and CSI-u encodings. Reuse the session-only profile action; no global default change or panel.
- L5: RED: missing actions and no binding from either prompt chord. GREEN: 434 focused tests; typecheck clean. The prompt decodes only these two chords, leaving other assignments to Pi's reserved-key filter. Pi's input buffer preserved all eight probed sequences; 96 existing keymap capture cases matched base (exit, stdout, stderr). No physical keyboard test.
- L6: Parent repeat failed 1/434 (startup beta advanced to alpha, not gamma). Independent review reproduced two different fixture homes freezing different startup profiles, confirmed S2 and the S1 cycle/wrap logic. Shared the fixture home. Parent rerun: 434/434, typecheck clean. The independent copy lacked Git metadata for sidebar tests and the verifier could not rerun in the linked checkout.
- L7: Extended both Herdr privacy assertions to include the new private channel after the first suite reported the unlisted listener. Parent reruns: gentle-ai 247/247, gentle-shell 361/361, typecheck clean. Final npm test: 12,566 passed, 107 skipped, 0 failures; provider contract and runtime harness passed.
- L8: Slice 40ce6a14a..a1f9d75f8 (248 changed lines). Earlier local/keymaps work is outside this slice. Local only.
