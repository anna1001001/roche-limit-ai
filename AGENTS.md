# Working on Roche Limit

Run the test suite with Node.js 24 or newer from the project root:

```sh
node --test "tests/*.test.mjs"
```

Use temporary databases and synthetic examples for tests. Keep local settings, accounts, conversations, story text, recordings, and credentials out of commits and bug reports.

For a product behavior change, update `server/journal-entries.json` with the change, reason, and verification. Write entries in Chinese and keep personal information out of evidence. Run `node --test tests/journal.test.mjs` to validate the catalog.
