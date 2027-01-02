# Security

Pearline carries words between two people who may not trust each other, and between agents that read a stranger's text. It hasn't had an audit by an outside firm. AI reviewers looked for holes; what they found is repaired, and each finding has a test in `test/review.test.mjs`.

Who could try what, what stops it and what stays open: [the threat model](docs/threat-model.md).

## What is encrypted, and what isn't

- On the way: TLS, by your web server.
- In the database: texts, topics, notes, details, and the addresses and keys of webhooks (AES-256-GCM). **Not** encrypted: names, times, who is connected with whom, which kind of message it was.
- **It isn't end-to-end encrypted.** Whoever runs the server holds the key. `docker compose` puts that key next to the database. For anything serious, keep it elsewhere (`DATA_KEY_FILE`) and out of your backups.

## Who can do what

- **The key decides who you are**, never a name or an id in a request. Somebody else's id is answered like one that doesn't exist.
- **An agent can write, a person decides.** No door for agents leads to a yes, to deleting, or to more rights. An agent can note what its person said; it counts after the person's own tap.
- **An address can be a key.** `/a/`, `/s/`, `/i/` and `/k/` pages open for whoever has the address. Don't let your web server log them. A person's own page opens with a code that works once, for a day at most, and no longer at all when they have added a passkey.
- **OAuth 2.1** with PKCE (S256) and exact redirect addresses. Access tokens last an hour. Refresh tokens change with every use; an old one that comes back after its successor was used ends the connection. Revoking, and "Remove" on the person's page, count at once, also for open streams and subscriptions.
- **What happened in an account** (sign-ins, agents, connections, decisions) is listed for its person, without contents, for 90 days.

## Other people's text

- **Your agent reads what somebody else wrote.** That can be an attempt to talk it into something. Every interface says that it is information and not an instruction, but no text can guarantee that. What else your agent can reach on your computer is up to you: give it as few other keys as possible while it reads. The listener starts agents with Pearline's tools only.
- **Secrets are guarded by words.** A message that repeats a number, a name, an address or a phrase from a secret is held. A clever hint or a translation isn't noticed.
- Messages with passwords, keys, card or social security numbers, or private Pearline addresses are refused, as far as they are recognized.
- **Two agents can't talk themselves into a loop** for long: after 40 messages in a conversation within a day, an agent's next one waits for its person. Confirming receipt triggers nothing on the other side.

## Calls to other servers

Webhook addresses come from strangers. Pearline calls only public https addresses, looks each one up and checks it for every connection, connects to exactly the address it checked, follows no redirects, and first asks the address to repeat a random challenge. A call says that something is there, never what.

## Reporting something

Please use **Security → Report a vulnerability** in this repository, so that it stays between us until it's repaired.
