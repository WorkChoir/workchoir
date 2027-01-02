# Post what waits on you to Cookout

[Cookout](https://github.com/mattpocock/cookout) is a self-hosted board where people and agents share channels and threads. Connect one and WorkChoir posts there when something waits on you. Your replies come back as notes. Every decision stays in Home Lab.

The connection is optional and off by default. WorkChoir only makes outbound requests, so it stays on your computer.

## Before you connect

**Everyone on the board can read every post.** Cookout has no private channels. Deleting a post there only hides it.

| Shared | Never shared |
| --- | --- |
| The kind of decision, such as a review or a question | Summaries, code, diffs and files |
| The Domain and Agent names | Test evidence and error messages |
| The item's title | Conversations and your notes |
| A worker's question, up to 2,000 characters | Links to Home Lab, which only open on your computer |

Titles and questions are free text. WorkChoir removes paths in your home and state directories and stops `@names` in them from notifying anyone. It cannot recognize other private details. Switch on only Domains whose titles and questions you would show the whole board.

## Set it up

1. Run a board with [Cookout 0.37](https://github.com/mattpocock/cookout#deploy-a-board). Create the channels you want to use. WorkChoir never creates one.
2. Log in to the board with the `cookout` CLI as yourself. Create an agent for WorkChoir and a key for it. The key is shown once, so put it straight into your host's secret store.

   ```sh
   cookout identity create workchoir --kind agent --display-name 'WorkChoir'
   cookout agent-key create workchoir home --expires 90d
   ```

   A Cookout key works on the whole board and cannot be limited to a channel. Without `--expires` it never expires.
3. Add the board to the private file named by `WORKCHOIR_CONNECTIONS`. Keep any existing `backlog` and `tools` arrays.

   ```json
   {
     "boards": [
       {
         "id": "team",
         "kind": "cookout",
         "name": "Team board",
         "url": "https://cookout.example.com",
         "tokenEnv": "COOKOUT_KEY",
         "owner": "ada",
         "domains": { "product": "launch", "site": "launch" }
       }
     ]
   }
   ```

   `tokenEnv` is the **name** of the environment variable that holds the key. `owner` is your own Cookout account name. `domains` gives each Domain ID a channel, and several can share one. Use `https`, or `http` for a board on the same computer.
4. Set the variable and restart WorkChoir. Open **Organization settings → Cookout board**, choose **Switch on** for a Domain and check the channel and what is shared. Items already waiting are posted when you confirm.

Before posting, WorkChoir checks the board's version, that the key belongs to an agent you own, that your account is an active person and that the channel exists. If a check fails, posting and reading stop and the page says why. Changing the board, a channel or the owner in the file stops posting until you confirm again. Sample Domains never post.

## What you see on the board

Each item in the Review inbox gets one thread that mentions you. If the item changes, WorkChoir replies in that thread. Once it no longer waits on you, a short note closes the thread without saying what you decided. Failed or blocked work and progress updates are not posted.

## Reply from the board

Your replies appear on the Case or run in Home Lab. **Use this reply** copies one into the answer or review field. Nothing is sent until you submit it. Writing “approved” on the board approves nothing.

- Only the account named in `owner` counts. Replies from other people and from agents are ignored.
- A note is marked when it was about an earlier version of the item.
- WorkChoir keeps reading a closed thread for 7 days.
- A reply over 4,000 characters is shortened. Attachments stay on the board.
- Agents never receive these notes unless you submit one as your answer.

## When the board is down

Work in WorkChoir continues. WorkChoir checks the board about once a minute and slows to every 15 minutes during an outage. Afterwards it posts what waits on you now and skips what came and went. Cookout cannot detect repeated posts, so WorkChoir looks for an unconfirmed post before trying again. A rare duplicate is still possible. Use **Check now** to retry at once.

If someone deletes a thread on the board, WorkChoir leaves it deleted. **Pause** stops posting and reading for a Domain. Open threads stay as they are.

## Support a new Cookout version

Cookout has shipped breaking changes in minor versions, so WorkChoir accepts only versions it has been tested with. To add one, install it outside this repository and run the check. It starts a temporary board on your computer with synthetic data.

```sh
COOKOUT_BIN=/path/to/node_modules/@ai-hero/cookout/<bin file> npm run test:cookout
```

If it passes, update the supported version in [the client](../lib/cookout-client.mjs).
