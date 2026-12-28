# Fixtures fremder Bibliotheken (nur für Tests, nicht im App-Bündel)

Die JSON-Dateien enthalten Eingaben und Erwartungen aus den Testdateien der folgenden Bibliotheken. Sie wurden mit
einem Skript aus den Testdateien gelesen (Python `ast` bzw. TypeScript-Parser, nichts ausgeführt) und in die Form
`{ name, text|html|eml, eigen|eigenHtml|kopf, quelle }` umgeformt. Die Inhalte selbst sind unverändert. Die
Lizenztexte liegen in `lizenzen/`.

| Datei | Quelle | Stand (Commit) | Lizenz | Aus |
|---|---|---|---|---|
| `talon-text.json` | https://github.com/mailgun/talon | 44d1fa5e5b511734f9ed2eeb727dc57218446c22 | Apache-2.0 (`lizenzen/talon-Apache-2.0.txt`) | `tests/text_quotations_test.py`, `tests/fixtures/standard_replies/*` |
| `talon-html.json` | https://github.com/mailgun/talon | 44d1fa5e5b511734f9ed2eeb727dc57218446c22 | Apache-2.0 | `tests/html_quotations_test.py`, `tests/fixtures/html_replies/*` |
| `quotequail.json` | https://github.com/closeio/quotequail | a7d52517a4b6ee4652f4a69be882fb34666e9476 | MIT, Copyright (c) 2015 Elastic Inc. (Close.io) (`lizenzen/quotequail-MIT.txt`) | `tests/test_quote.py`, `tests/test_unwrap.py`, `tests/test_unwrap_html.py`, `tests/files/*` |
| `github-erp.json` | https://github.com/github/email_reply_parser | 8d1b096e622832572f9ba6c9a44c67d9379694e3 | MIT, Copyright (c) GitHub (`lizenzen/email_reply_parser-MIT.txt`) | `test/email_reply_parser_test.rb`, `test/emails/*` |
| `crisp.json` | https://github.com/crisp-oss/email-reply-parser | 72a0f6ca17c8015ac3bbbd31d06663377d69523f | MIT, Copyright (c) 2021 Crisp IM SAS (`lizenzen/crisp-email-reply-parser-MIT.txt`) | `test/test.js` (`SAMPLE_HEADERS`, `NOT_HEADERS`, Fixtures in `test/fixtures/*`) |

Änderungshinweis (Apache-2.0, Abschnitt 4b): Die Talon-Testfälle wurden aus Python-Quelltext in JSON überführt; die
Texte der Mails und die erwarteten Antworten sind wörtlich übernommen.
