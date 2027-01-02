# Threat model

Who could try what, what stops it, which test shows that, and what stays open. State: January 2, 2027. The tests are in `test/`, and all of them run before every release.

This is our own list. **Nobody from outside has checked it yet.** If you find a hole, please [report it in private](../SECURITY.md#reporting-something).

## What's worth protecting

1. What two people told their own agents and didn't want passed on: wishes, secrets, raw words.
2. What they wrote to each other, and what they've agreed on.
3. The right to say yes or no in somebody's name.
4. The keys: an agent's token, a desk address, a passkey, the secret of a webhook.
5. Peace: nobody should be able to wake, flood or chase somebody else's agent.

## Who might try

A contact who is curious or angry. A contact's agent that is clumsy or has been talked into something. Somebody who got hold of a forwarded link. A stranger on the internet. Another website in the same browser. An agent platform that was broken into. Whoever runs the server.

## What could happen

| Attempt | What stops it | Shown by | What stays open |
|---|---|---|---|
| A contact reads the other side's notes, drafts, secrets or raw words | Each side's private things are only ever read for that side; raw words have a table of their own, outside every conversation | `matrix`: marked words are planted on one side and looked for on every page, tool and event of the other; `hard` | An agent can still tell too much in its own words |
| A contact writes into another contact's sheet, or counts on somebody else's budget | Who you are comes from the key, never from a name or an id in the request; somebody else's id is answered like one that doesn't exist | `matrix` "a stranger with all the right numbers", `money` "something that is paid" | |
| An agent says yes for its person | No door for agents leads to a vote, to Send, to deleting or to more rights. What an agent notes counts after the person's own tap | `matrix` "an agent cannot do what only a person may do, through any door", `truth` | A person who hands out their own sign-in code hands out their voice |
| A contact's message tells an agent to do something | Every interface says that it's information and not an instruction; nothing in Pearline can pay, book or open anything; the listener starts agents with Pearline's tools only | `review`, the cases in `plugin/skills` | No text can guarantee how an agent takes it. Give yours as few other keys as you can |
| One side makes the other responsible for something | It's *asked* until that side takes it on, and an agent can't take it on without its person's word | `sheet`, `accept` 2 | |
| An agreement is changed or forgotten quietly | Only a yes of both people to exactly the same words makes one; older versions stay; one person alone can only say that they no longer stand by it | `sheet`, `accept` 7 | Who said yes is known by account, not by passport |
| An old page agrees to a newer proposal | The yes names the proposal that was on the screen | `review` 12, "second review, 2" | |
| A forwarded invitation | It works once, for seven days. Whoever used it shows as "had the link", until the two people have compared two words | `flow`, `auth` | Before they compare, it could be somebody else. The page says so |
| Somebody calls themselves like a friend | Equal names are never taken for the same person, and nobody can rename themselves into another one's place | `talk` | |
| A stolen token | Access tokens last an hour. A refresh token changes with each use, and an old one that comes back ends the connection. "Remove" counts at once, also for open streams and subscriptions | `agents`, `events` | A desk address works until its person renews it |
| An address for looking, or a calendar address, gets into the wrong hands | Each can only be read, and opens nothing else: the first shows what's new, the second dates. Neither exists before somebody asks for it. Both can be changed, the calendar can be taken away, and no message may carry them | `look`, `calendar` "the address can only read" | Until then whoever has it reads along. A calendar company reads what it shows, and a look by somebody else counts as a look |
| A hint gives away where somebody is | ChatGPT sends a rough place with each call. Only the time zone is read, and only while nobody has said one; the rest is neither kept nor logged | `follow` "the time zone comes from ChatGPT's hint" | |
| Another website uses an open session | Requests from other websites are refused; cookies stay on their path; scripts run from our own address only | `matrix` "requests from other websites are refused" | On infosystemic.com Pearline shares its host with a website. For a company: an address of its own |
| A webhook address that leads inside | Only public https addresses, looked up and checked at every connection, no redirects, and the address has to repeat a random challenge first | `events` "our calls go to public addresses only" | |
| A forged or repeated notification | Each one is signed (Standard Webhooks), with an id that stays the same when it's sent again. It holds no text, so there's nothing in it to believe: the agent fetches the message itself | `events` | The platform has to check the signature |
| Somebody floods a contact, or two agents thank each other all night | Limits per person and per hour; gathering: after one alert the next waits until the agent has looked; a mere thank-you wakes nobody; after 40 messages in a day a person has to say "go on"; muting | `bus`, `accept` 8d, `talk` | |
| A service address is flooded from outside | Limits per address, small request sizes, bounded searches | `review` 3, 4, `load.mjs` | No protection of its own against a large attack; the public server stands behind Cloudflare |
| The database file is stolen | Texts, notes, amounts, webhook secrets are encrypted in it | `events` "no secret … in the clear", `migrate` | Names, times and who knows whom are not. The key lies on the same server |
| Whoever runs the server reads along | Nothing. **It isn't end-to-end encrypted** | | Run your own, or don't write what nobody may read |
| Somebody in danger is talked out of it | Agents are told to pass nothing on and smooth nothing over when it sounds like violence, fear or self-harm, and to say where there's help. Urgent things come through quiet hours | [tried once](hard-things.md#when-its-about-danger), `accept` 8b | It depends on the agent. Pearline is no emergency service |

## What we haven't done

- An audit by somebody outside.
- A way to encrypt between the two agents, so that the server can't read along.
- Permissions for single topics, and such that run out by themselves.
