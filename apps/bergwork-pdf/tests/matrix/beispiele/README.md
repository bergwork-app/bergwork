# Why a check was loosened: one picture each

A check of the matrix may only get softer with a picture here that shows why the red was no fault of the editor, and what
still turns it red. Left before, right after. The red proof (`run.mjs --rotprobe`) has to stay red for all six checks.

| Date | Check | What it calls right now | Picture | Still red |
|---|---|---|---|---|
| 2026-12-22 | `ghost`, `picture` | not judged where an annotation or form field lies on the object's old or new place: it is an object of its own and stays when the text under it goes | `rest-am-alten-platz-ist-ein-feld.png` (`pdfjs/issue18823.pdf`): the digits are deleted, the link frames stay | anything left on a place without annotations (`--rotprobe` ghost) |
| 2026-12-22 | `picture` | up to 8 % of the ink of a moved object on other pixels (before 3 %); 3.6 to 5.5 % seen in 14 files, glyph edges only | `verschoben-fuenf-prozent.png` (`pdfjs/bug1974436.pdf`, 5.46 %) | half a word covered is 52 % (`--rotprobe` picture) |
| 2026-12-22 | all | an operation the editor refuses with a reason (`unsupported-operation`: XFA forms, damaged page structure, no form) is "not applicable", not an error: nothing was drawn | no picture, the reason stands in the cell | every other error |
| 2026-12-22 | `visible` for `formular-haken` | not loosened: the matrix had sent the name of the state, the editor takes `true`/`false`; 30 of 30 cells were our fault | – | a tick that does not show |

Not loosened, although asked for by the first run: `undo` stays exact to the bit, also where the largest difference is 1 of 255.
