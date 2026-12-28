# Craft upstream (WordCraft, GridCraft, DeckCraft)

`craft.lock.json` pins each repository to a release tag and commit. Our changes are a patch series per repository in
`patches/<repo>/NNNN-*.patch` (git format-patch, applied in name order by `scripts/fetch-upstream.mjs`).

- **Build the runtime:** `node scripts/fetch-upstream.mjs [--reference ~/source/craft]`, then
  `node scripts/build-runtime.mjs [word|sheets|slides]` (see its header for systemd-run and tools). Commit the runtime
  only in finished states (docs/office/PLAN.md § „Wohin mit der WASM-Runtime“); `runtime/manifest.json` records which
  patches each runtime contains.
- **Add a patch:** change the checkout in `.upstream/<repo>`, add a regression test there, show it red without the
  fix, commit in the checkout and `git format-patch -1 --stdout > patches/<repo>/NNNN-short-name.patch`. Offer it
  upstream (issue or PR) and note the link in the patch's commit message when there is one.
- **Update upstream:** change tag and commit in the lock, run fetch-upstream (patches that no longer apply: rebase
  or drop them if upstream fixed it), rebuild the runtimes, run the office specs, one commit.
