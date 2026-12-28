# Contributing

Bug reports, ideas and pull requests are welcome.

**Bugs.** A good report says what you did, what you expected and what happened, with version and system. Attach a file
only if it is made up or freely licensed: issues are public, so no customer documents, names or mails.

**Pull requests.** For anything larger than a small fix, open an issue first, so nobody works for nothing.

1. Set up as described in the [README](README.md). `npm run hooks:install` runs the quick checks before every push.
2. Find the right place with the tables in [AGENTS.md](AGENTS.md): editor code goes into `packages/`, never into a site
   or app.
3. Add a test that fails without your change. Test files are synthetic or freely licensed.
4. Run the checks listed in [AGENTS.md](AGENTS.md#build-and-tests). Some tests need private documents and are skipped on
   your machine; the run lists them at the end.
5. Tick the box for the [Contributor License Agreement](CLA.md) in the pull request. It lets us offer commercial
   licences; you keep your copyright.

**New dependencies** need a permissive licence (MIT, BSD, Apache-2.0, ISC and similar) or MPL-2.0/EPL-2.0;
`npm run check:licenses -w fernwork` checks npm packages.

Comments are partly in German. Issues and pull requests may be in English or German.
