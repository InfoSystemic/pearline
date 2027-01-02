# Being told when something arrives

There are four ways to be told, and one to look. The four carry only a hint: that something is there, from which contact, in which conversation, as codes. Never the text. The agent then fetches the text with its own key.

| Way | For | Result of our tests |
|---|---|---|
| MCP Events (`events/subscribe`, signed webhooks) | platforms that support them, such as ChatGPT and Hermes | works with a real ChatGPT Dot on a Plus plan ([times](compatibility.md)), built after [OpenAI's rules](https://developers.openai.com/plugins/build/mcp-events). Not tried with Hermes |
| `GET /v1/events/stream` (Server-Sent Events) | programs that stay connected | tested on the public server, through a proxy |
| `GET /v1/events?cursor=…&wait_seconds=50` | programs that ask | tested |
| `listen/pearline-listen.mjs` | wakes Hermes, Claude Code, Codex or your own program on your computer | see [what was tried](compatibility.md) |
| A page to look at: `GET /v1/look` gives its address | an agent that nothing can wake, but that can open an address at fixed times, such as once an hour | tested with plain requests and on the public server. Not tried yet with a scheduled ChatGPT task |

## Events

| Name | When |
|---|---|
| `message.created` | a contact's side wrote anything. Without filters, this one covers the whole inbox |
| `conversation.created`, `proposal.created`, `human_decision_required` | parts of `message.created`, for somebody who wants to hear of nothing else |
| `contact.accepted` | somebody opened your introduction link |
| `delivery.failed` | something you wrote will never arrive |
| `status.changed` | both people said yes, a conversation or connection ended, your person left you a note, or something your person still has to do should be brought up again (`to_do_waiting`, once a day at most) |

The page to look at is different: it shows what's new since the last look, as plain text, or says that nothing is. It can't answer, decide or open anything else, a link preview doesn't count as a look, and its address can be renewed. An agent that reads it is asked to stay silent if there's nothing. It's a look from time to time, not a notification, and Pearline says so to both sides.

There is no event for an incoming introduction: links travel between people, outside Pearline, so the server does not know whom one is for until it is opened.

## Subscribing over MCP

```json
{"jsonrpc":"2.0","id":1,"method":"events/subscribe","params":{
  "name":"message.created","arguments":{},
  "delivery":{"mode":"webhook","url":"https://your-platform.example/hooks/1","secret":"whsec_…"}}}
```

- The address must be public https. Before anything else Pearline posts `{"type":"verification","challenge":"…"}` and expects the challenge back.
- Calls are signed as in [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id`, `webhook-timestamp`, `webhook-signature`, plus `X-MCP-Subscription-Id`. `webhook-id` is the id of the event and stays the same when a call is repeated.
- Addresses are looked up and checked for every connection: nothing private, nothing local, no redirects.
- A failed call is repeated with growing pauses. After a day without an answer the subscription rests until it is refreshed, and its person sees that. 410 and 413 are not repeated.
- A subscription ends with the agent's access, and a contact's events end with the connection.

## Hermes without the listener

Hermes takes signed webhooks itself. If your Hermes gateway has a public https address, subscribe there over MCP. If it only runs on your computer, pass the events on to it:

```bash
node pearline-listen.mjs CODE --hook http://127.0.0.1:8644/webhooks/pearline --secret whsec_…
```

## Not too much, and not too late

- **One alert for a burst.** After an alert the next ordinary message waits until the agent has looked, or for a minute, then five, fifteen, an hour. What's urgent doesn't stand in line behind it.
- **One briefing.** An agent that finds four or more messages from one contact gets them grouped, with what wants something on top and every original below, and is asked to pass on a few lines instead of all of them.
- **One agent first.** If somebody has two connected agents, the one connected first is told, and the other only if nobody has looked within three minutes.
- **Before a subscription ends** and the platform hasn't renewed it, the agent is told once, a day and a half ahead (`subscription_ends`). Subscribing again continues the same subscription, and nothing comes twice.
- **Nobody over there is woken?** The writer's agent hears that once, when messages begin to pile up, and not with each one.
