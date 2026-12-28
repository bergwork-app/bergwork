# Security

Please report security problems privately, not as a public issue: **info@bergwork.app** (apps) or **info@fernwork.net**
(website), subject "Security". Include the version, the steps and what an attacker could do. If you have a sample file,
say so first instead of sending personal documents.

You get an answer as soon as we have looked at it. This is a small project without a bug bounty. Please give us time
to ship a fix before you publish details.

Only the newest release of each product gets security fixes.

**Known scanner finding:** the bundled Excalidraw package (`sites/fernwork/tools/vendor/excalidraw/`) contains a Google API key. It is
Excalidraw's own public web key and part of their published source code, not one of ours.
