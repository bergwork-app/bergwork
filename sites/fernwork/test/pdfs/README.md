# Private PDFs

Real-world PDFs and `private-docs.json` belong in this folder. Everything here except this file is gitignored.

`private-docs.json` maps the neutral keys used by the specs to file names and to texts of the document:

```json
{ "some-plan": { "file": "Real name.pdf", "texts": { "title": "A line in the document" } } }
```

In a spec: `privatePdf('some-plan')`, `privateText('some-plan', 'title')` and
`test.skip(!existsSync(path), MISSING_PRIVATE_PDF)`. Never write a file name or a sentence of a private document into
code, a test title, a comment or a commit message. Without the folder's content those specs are counted as not run.
