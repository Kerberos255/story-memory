# Story Memory

[简体中文](README.md) · English

The brass key has changed hands three times, and no one has shown up at the old clock. Hundreds of messages later, who remembers what happened?

**Story Memory** is a SillyTavern extension that turns past events into summaries and records. You can go back and find a thread yourself, or let the model look things up as it writes the next reply.

![Story Memory timeline showing summaries by message, with search and a grouped view](docs/screenshots/timeline.png)

## Install it and try one summary

1. Use **SillyTavern 1.13.2 or later**. Go to **Extensions → Install Extension** and paste `https://github.com/Kerberos255/story-memory`.
2. Open a chat with an AI reply and click **✦ 剧情记忆** (Story Memory) above the message box. Refresh once if the button doesn't appear after installation.
3. In **摘要** (Summaries), look for **首次摘要** (First Summary), then click **生成单条摘要** (Summarize One Reply). This tries the latest pending reply without backfilling the chat or hiding the original. After the first successful summary, the first-run card goes away.

Automatic summaries and automatic hiding are off on a fresh install. See how the first summary reads before deciding whether to turn them on. An update keeps your settings.

## Find an old thread

- **Revisit a scene.** Search the timeline or enter a message number such as `#42`. Check the original message, edit the summary, or delete it. Switch to the grouped view when you want to skim a longer stretch of the story.
- **See who last had the key.** Search the item list by name or alias and check the holder, location, and source. Characters, places, and plans each have their own view. Correct a record or lock a field you don't want updated automatically. A last-known location isn't presented as a confirmed current one.
- **See what the next reply can draw on.** Open **设置 → 记忆发送 → 预览发送内容** (Settings → Memory Sending → Send Preview). See which records would be sent in detail, listed by name, or left out. Expand **角色知情预览** (Character Knowledge Preview) to see what a character is recorded as knowing, hearing, or suspecting, and where it came from. This view doesn't change what gets sent or hide information from the model.

![Item list showing the brass key, paper map, and lantern with their owners or locations](docs/screenshots/items.png)

![Character Knowledge Preview on a narrow screen, showing hearsay and suspicion with source messages](docs/screenshots/mobile-knowledge.png)

*Screenshots show a fictional example in an isolated SillyTavern setup, not a player's save. Button labels in this guide match the Chinese interface shown.*

## How the model finds past details

### Automatic recall: relevant notes go with the normal reply

History search is on by default. Story Memory picks relevant notes from the current chat's records and includes them in the normal request. You don't need tool lookup or an embedding service for this.

To send less, open **记忆发送** (Memory Sending), lower the length limit, or turn off specific record categories. The default cap is **16,000 tokens**, subject to the context room SillyTavern has available. Use the preview to check the effect of your changes.

### Semantic search: find the same idea in different words

Suppose you mention “the promise by the clock tower” but the notes say “meet by the old clock.” To search by meaning, turn on **启用语义检索** (Semantic Search) under **设置 → 记忆检索** (Settings → Memory Retrieval), then open **向量模型配置** (Vector Model Settings) to enter your embedding service URL, key, and model. Semantic search and reranking start off. Local search stays available if the embedding service is slow or unavailable.

### Tool lookup: let the model check a missing detail

If the brass key didn't come through automatic recall, the model can check its item record and look up the summary where it appeared. Tool lookup works with or without semantic search.

1. Enable **Function Calling** in SillyTavern's **AI Response Configuration**. Your main chat model and API provider both need to support tools.
2. In Story Memory, open **设置 → 记忆检索** (Settings → Memory Retrieval) and switch on **启用工具检索** (Tool Lookup). It's off by default, works in one-on-one chats, and doesn't need an embedding service. If the switch is unavailable, check Function Calling and the current model and API.

The model can look up records by name or alias and search summaries by short keyword, message number, or a range of up to **200 messages**. Summary hits give a short excerpt and source, not the full chat text. Summaries invalidated by a swipe won't come back in results. A missing hit doesn't mean the event never happened.

The default is **1 lookup per reply, with up to 5 queries per lookup**, shared by records and summaries. Under **工具检索配置** (Tool Lookup Settings), choose 1–3 calls per reply and 1–10 queries per call. SillyTavern only makes a follow-up request to the main model when a lookup runs. Raising the limit can mean more than one follow-up; multiple queries in one lookup do not each trigger a separate request. An internal lookup failure asks the model to continue with what it has, without an automatic retry. If the main API rejects the entire generation request, SillyTavern still reports the error.

![Memory Retrieval settings with separate switches for semantic search and tool lookup](docs/screenshots/retrieval.png)

## Choose how to summarize

- **Let it run automatically.** Turn on **自动摘要** (Automatic Summaries) in **摘要设置** (Summary Settings). By default, it waits for one more AI reply before processing and catches up on at most five messages per turn. This leaves room for rerolls. The five-message cap doesn't apply to manual catch-up.
- **Use a different model for summaries.** Under **摘要 API** (Summary API), choose **独立副 API** (Separate Summary API). Set its URL, key, and model without changing the main chat connection. The default timeout is 180 seconds and can be changed.
- **Retry a stuck summary.** The progress section on the Summaries page shows the reason and lets you retry that message. Temporary network errors get a limited number of retries.

## Where your data goes

- **Memories stay with the chat.** Manual or automatic summaries send the relevant story text and background to whichever API you chose for summaries.
- **Regular replies use the main API.** Selected memories go with the request. When the model looks something up, the result goes to the main API to finish the current reply. Results remain in the local chat record; the extension doesn't resend old results or delete the original messages.
- **Semantic search and reranking use your configured service only when enabled.** The browser sends the text needed for retrieval and caches the vector index locally. It doesn't contact the prefilled `https://api.siliconflow.cn/v1` when both options are off.
- Separate summary and embedding API keys are saved in extension settings. Don't share backups that contain keys. Refreshing the separate API's model list sends no story text.

## Restore hidden messages before disabling or removing the extension

If you used automatic hiding, turn it off first. For each chat you want to restore, open **摘要** (Summaries), click **恢复已隐藏正文** (Restore Hidden Messages), and refresh to check. Do this before disabling, uninstalling, or rolling back. Hiding doesn't delete messages, and restoring them doesn't delete summaries. The extension doesn't go through your other chats for you.

## Developer tests

```bash
npm test
npm run check
node tests/retrieval-benchmark.mjs
```

There are no extra npm dependencies. GitHub Actions runs the tests on Node.js 22 and 24.
