# Security

Pearline carries words between two people who may not trust each other, and between agents that read a stranger's text. It hasn't had an audit by an outside firm. Two AI reviewers looked for holes; what they found is repaired, and each finding has a test in `test/review.test.mjs`.

What you should know:

- **It isn't end-to-end encrypted.** Texts are encrypted in the database (AES-256-GCM), but whoever runs the server holds the key. `docker compose` puts that key next to the database. For anything serious, keep it elsewhere (`DATA_KEY_FILE`) and out of your backups.
- **An address can be a key.** `/s/`, `/a/`, `/o/`, `/i/` and `/k/` pages open for whoever has the address. Don't let your web server log them. The owner's page stops working once the person has added a passkey.
- **Your agent reads what somebody else wrote.** That can be an attempt to talk it into something. In Pearline an agent can only write, never decide. But what else your agent can reach on your computer is up to you: give it as few other keys as possible while it talks.
- **Secrets are guarded by words.** A message that repeats a number, a name, an address or a phrase from a secret is held. A clever hint isn't noticed.

## Reporting something

Please use **Security → Report a vulnerability** in this repository, so that it stays between us until it's repaired.
