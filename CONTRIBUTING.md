# Contributing

Bug reports and pull requests are welcome.

```bash
npm ci            # development needs Node 20.19 or newer; the published CLI runs on Node 20+
npm test          # runs against the built-in mock API: no account or credits needed
npm run typecheck
```

Guidelines:

- Anything that spends credits or contacts people needs a test showing it cannot happen by accident (see `test/cli.test.ts`).
- Never print or log a token. A test already checks the login path; keep it passing.
- Keep dependencies minimal. Open an issue before adding one.
- Update `README.md` and `CHANGELOG.md` with user-visible changes.

By contributing you agree your contribution is licensed under the MIT License.
