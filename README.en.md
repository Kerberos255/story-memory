# Story Memory

[简体中文](README.md) | English

A story memory extension for SillyTavern. When a story gets long, it helps you keep track of what happened, who took what, where people went, and which plans are still open. Browse the records yourself or let the model look things up while writing the next reply.

## Install and get started

1. Use **SillyTavern 1.13.2 or later**. Go to **Extensions → Install Extension** and paste `https://github.com/Kerberos255/story-memory`.
2. Click **✦ 剧情记忆** (Story Memory) above the message box. If it doesn't appear after installing or updating, refresh the page once.
3. Open **摘要** (Summaries) and try **生成单条摘要** (Summarize one reply). A fresh install won't summarize older messages or hide them on its own. Once you've seen the result, decide whether to turn on automatic summaries or automatic hiding. Updating keeps your existing settings.

## Find things in a long story

- **Revisit the timeline.** Search saved summaries or enter `#message-number` to jump to a specific message. You can view the original message, edit a summary, or delete it. Older summaries can be grouped into larger sections.
- **Browse the story records.** Find characters, items, places, and plans by name or alias. See who last had an item, correct the record yourself, and lock important fields when needed. Older locations and owners are marked as historical or needing verification, not presented as new events.
- **Keep replies on track.** Story Memory can find relevant notes locally and include them with your normal request. To see what was sent, open **记忆发送 → 发送预览** (Memory → Send Preview). Expand **角色知情预览** (Character Knowledge Preview) there to see what the records say a character knows and where each note came from. The preview does not change what gets sent.

## Let the model look things up

Say the model remembers that **Mina picked up the brass key**, but doesn't know **who has it now**. Before writing the next reply, it can look up two things at once: the item record for the current holder and a summary for what happened earlier.

1. In SillyTavern's **AI Response Configuration**, enable **Function Calling**. Your chat model and API provider need to support tool calling.
2. In Story Memory, open **Settings → Memory Retrieval** (设置 → 记忆检索) and switch on **Tool Lookup** (启用工具检索). It's off by default and works in one-on-one chats, not group chats. No separate embedding service is needed. If the switch is unavailable, check whether Function Calling is enabled and supported by your model and API provider.

The model only looks things up when needed. It can look up records by exact name or alias, and search summaries by short keyword, message number, or a range of up to 200 messages. Summary results contain a short excerpt and its source, not the original chat text. Summaries invalidated by a swipe won't be returned. A missing result doesn't mean the event never happened.

By default, the model can look things up **once per reply, with up to five items per lookup**. Records and summaries count toward the same limit. In **工具检索配置** (Tool Lookup Settings), you can set 1–3 calls per reply and 1–10 items per call. Turning off tool lookup doesn't turn off automatic recall. If the lookup itself fails, Story Memory asks the model to continue with what it has and doesn't retry automatically. If the main API rejects the whole generation request, SillyTavern shows that error.

## Common settings

| What you want to do | Where to look |
| --- | --- |
| Summarize automatically | Turn on automatic summaries. By default, the extension waits for 1 AI reply and catches up on at most 5 messages per turn. Manual summaries aren't subject to that cap. |
| Use a different model for summaries | Choose a separate summary API and enter its URL, key, and model. This won't change your main chat connection. The default timeout is 180 seconds and can be changed. |
| Send less memory | Lower the memory length limit or turn off the record categories you don't want to send. Check Send Preview first. The default cap is 16,000 tokens, subject to SillyTavern's context budget. |
| Find old events by meaning | Optionally enable semantic search and set an embedding service URL, key, and model. It's off by default. Local search still works if the service is slow or unavailable. |
| Recover from a failed summary | Check the progress panel and retry the affected message. Temporary network errors are retried a limited number of times. |

## Where does my data go?

- Memories are saved in the current SillyTavern chat. When you request a summary, manually or automatically, the relevant story text and background go to the main or separate API you chose.
- Normal chat requests include the memories selected for that reply. When tool lookup is on, the tool result goes to your main API so the model can finish the current reply. The result stays in your chat history. Story Memory leaves old lookup results out of later requests, including swipes, without deleting anything from the chat.
- Semantic search and reranking are off by default. If enabled, your browser sends relevant search data to the service you set. The prefilled address is `https://api.siliconflow.cn/v1`; the extension doesn't contact it when both features are off. The vector index is cached in your browser.
- Keys for a separate summary API and embedding service are saved in extension settings. Don't share backups that contain keys. Manually refreshing the list of summary models sends no story text.

## Before disabling, uninstalling, or rolling back

If you used automatic hiding, turn it off first. Open each chat you want to restore, choose **恢复已隐藏正文** (Restore Hidden Messages) in **摘要** (Summaries), and refresh to check that the messages are visible before you disable, uninstall, or roll back. Hiding doesn't delete your messages, and restoring them doesn't delete summaries. The extension doesn't go through other chats for you.

## Developer tests

```bash
npm test
npm run check
node tests/retrieval-benchmark.mjs
```

There are no extra npm dependencies. GitHub Actions runs the tests on Node.js 22 and 24.
