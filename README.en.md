# Story Memory

[简体中文](README.md) · English

Your character returns home, but the model has forgotten who they were supposed to meet at the ferry landing.

**Story Memory** is a SillyTavern extension that organizes long chats into story summaries and records. You can revisit earlier scenes, and the model can look up details while writing the next reply.

![Story Memory timeline showing summaries by message, with search and a grouped view](docs/screenshots/timeline.png)

## Installation and setup

1. Use **SillyTavern 1.13.2 or later**. Go to **Extensions → Install Extension** and paste `https://github.com/Kerberos255/story-memory`.
2. Open a chat with an AI reply and click **✦ 剧情记忆** (Story Memory) above the message box. Refresh once if the button doesn't appear after installation.
3. Keep chatting, then open **摘要** (Summaries) to see what has been summarized. By default, Story Memory leaves the most recent AI reply unsummarized to make room for a reroll.

Automatic summaries and automatic hiding are on for new installs. Opening an existing chat can catch up on up to five replies. Older messages are hidden only when a complete memory can take their place, and the original text is not deleted. Turn both off in **设置 → 摘要设置** (Settings → Summary Settings) if you prefer to start manually. Updates keep your settings.

### Optional: SPreset tool compatibility

If Tavern Helper is installed, installing or updating Story Memory checks its global scripts and imports or updates the SPreset selective tool-consumption patch. New imports are disabled by default. A verified older script is updated in place, preserving its name, location, enabled state, buttons, and data. An up-to-date script is left untouched; unknown, edited, or duplicate scripts are not overwritten. Without Tavern Helper, Story Memory continues to work normally. Deleting the patch manually does not recreate it repeatedly within the same version.

Enable this patch in Tavern Helper's global scripts only if you use SPreset's tool-argument-to-text consumption feature. It protects Story Memory's `story_memory_lookup` tool so the tavern can execute archive lookups natively; other recognized tools retain SPreset's existing behavior. The patch does not change SPreset settings or make additional model requests. It is currently compatible with SillyTavern **1.19.1** and verified SPreset source fingerprints. It does not take over SPreset when the version or source does not match, and leaves uncertain tool-call structures to native handling. Tavern Helper **4.13.2** has been verified. Disabling or uninstalling Story Memory does not automatically delete your global script.

## Timeline and records

- **Revisit a scene.** Search the timeline or enter a message number such as `#42`. Check the original message, edit the summary, or delete it. Switch to the grouped view when you want to skim a longer stretch of the story.
- **Check an item's last known holder or location.** Search the item list by name or alias and check the holder, location, and source. Characters, places, and plans each have their own view. Correct a record or lock a field you don't want updated automatically. A last-known location isn't presented as a confirmed current one.
- **Combine different names for the same record.** Open **合并称呼** (Merge Aliases) in a record and choose the target. If separate records share a name, use the source, known holder, or location to tell them apart. You can undo a merge.
- **Set aside a record.** Expand an item, place, character, or plan and choose **移出档案** (Remove from records). The record no longer appears in the list or record lookup. The original messages and summaries stay intact. To bring the record back, open **已移出** (Removed) in that category and choose **恢复** (Restore).
- **Check the source for a place or plan.** A place without a description can show a quotation and its message number. Expand a plan to see the source text for its latest recorded change when available.
- **See what the next reply can draw on.** Open **设置 → 记忆发送 → 预览发送内容** (Settings → Memory Sending → Send Preview). See which records would be sent in detail, listed by name, or left out. Expand **角色知情记录** (Character Knowledge Records) to see what a character is recorded as knowing, hearing, or suspecting, and where it came from. This view doesn't change what gets sent or hide information from the model.

![Item records showing the nautical chart, whistle, and ferry ticket with their owners or locations](docs/screenshots/items.png)

![Character Knowledge Records on a narrow screen, showing what Lin Yao knows and suspects, with source messages](docs/screenshots/mobile-knowledge.png)

*The screenshots show the Chinese interface; this guide includes the matching button labels.*

## Memory retrieval

### Automatic recall

History search is on by default. Story Memory picks relevant notes from the current chat's records and includes them in the normal request. You don't need tool lookup or an embedding service for this.

To send less, open **记忆发送** (Memory Sending), lower the length limit, or turn off specific record categories. The default cap is **16,000 tokens**, subject to the context room SillyTavern has available. Use the preview to check the effect of your changes.

The model receives message summaries and recaps together, in source-message order. Recaps show their source message range and include story dates or times when those can be confirmed.

**Archive Budget Share** defaults to **15%**. Recent summaries keep priority, then relevant characters, items, places, and plans get room. Any unused space goes back to summaries and history. Set it to **0%** to remove this reservation without turning off any record categories.

### Semantic search

Suppose you mention “the promise by the clock tower” but the notes say “meet by the old clock.” To search by meaning, turn on **启用语义检索** (Semantic Search) under **设置 → 记忆检索** (Settings → Memory Retrieval), then open **向量模型配置** (Vector Model Settings) to enter your embedding service URL, key, and model. Semantic search and reranking start off. Local search stays available if the embedding service is slow or unavailable.

### Tool lookup

If automatic recall leaves out an old nautical chart, the model can look up the chart by name to check its last recorded holder, or search the summaries for the handover. Tool lookup can be enabled on its own or alongside semantic search.

1. Enable **Function Calling** in SillyTavern's **AI Response Configuration**. Your main chat model and API provider both need to support tools.
2. In Story Memory, open **设置 → 记忆检索** (Settings → Memory Retrieval) and switch on **启用工具检索** (Tool Lookup). It's off by default and works only in one-on-one chats. If the switch is unavailable, check the requirements in step 1.

The model can look up records by name or alias and search summaries by short keyword, message number, or a range of up to **200 messages**. Summary hits give a short excerpt and source, not the full chat text. Summaries invalidated by a swipe won't come back in results. A missing hit doesn't mean the event never happened. A short item name may bring up possible record names. Use the full name to check details such as who had it or where it was. To see whether a lookup actually ran, check this reply's tool calls.

The default is **1 lookup per reply, with up to 5 queries per lookup**, shared by records and summaries. Under **工具检索配置** (Tool Lookup Settings), choose 1–3 calls per reply and 1–10 queries per call. SillyTavern only makes a follow-up request to the main model when a lookup runs. Raising the limit can mean more than one follow-up; multiple queries in one lookup do not each trigger a separate request. An internal lookup failure asks the model to continue with what it has, without an automatic retry. If the main API rejects the entire generation request, SillyTavern still reports the error.

An archive lookup returns current fields and earlier recorded changes separately, with source floor numbers. For longer histories, narrow the range or use the next-page hint.

After enabling tool lookup, open **查看检索记录** (Lookup History) to see the queries and actual results grouped by reply. Each chat keeps up to 20 recent calls in this browser. Refreshing or turning tool lookup off does not erase saved records; no calls are recorded while it is off. If browser storage is unavailable, new records last only until reload. The log is not added to chat files or sent to the AI.

![Memory Retrieval settings for history search, semantic search, and tool lookup](docs/screenshots/retrieval.png)

## Summary settings

- **Control the pace.** In **摘要设置** (Summary Settings), choose how long to wait before summarizing and how many recent messages to keep visible. Automatic catch-up handles up to five messages per turn; manual catch-up has no such cap.
- **Use a different model for summaries.** Under **摘要 API** (Summary API), choose **独立副 API** (Separate Summary API). Set its URL, key, and model without changing the main chat connection. The default timeout is 180 seconds and can be changed.
- **Retry a stuck summary.** The progress section on the Summaries page shows the reason and lets you retry that message. Temporary network errors get a limited number of retries. If the separate API reports that a summary was cut off, Story Memory keeps the original text and stops retrying automatically. Adjust the output limit before retrying manually.

## Data storage and API requests

- **Memories stay with the chat.** Manual or automatic summaries send the relevant story text and background to whichever API you chose for summaries.
- **Regular replies use the main API.** Selected memories go with the request. When the model looks something up, the result goes to the main API to finish the current reply. Results remain in the local chat record; the extension doesn't resend old results or delete the original messages.
- **Semantic search and reranking use your configured service only when enabled.** The browser sends the text needed for retrieval and caches the vector index locally. It doesn't contact the prefilled `https://api.siliconflow.cn/v1` when both options are off.
- Separate summary and embedding API keys are saved in extension settings. Don't share backups that contain keys. Refreshing the separate API's model list sends no story text.

## Restoring hidden messages

- **Turning the extension off:** Turn off the main **剧情记忆** (Story Memory) switch and save to restore messages hidden by the extension in the current chat. Summaries are kept. Turning off automatic hiding alone does not restore messages that are already hidden.
- **Before uninstalling or rolling back:** Keep the extension installed with its main switch off. Open each chat you want to restore and check that its original messages are visible. If any are still hidden, open **摘要** (Summaries) and click **恢复已隐藏正文** (Restore Hidden Messages).

## Developer tests

```bash
npm test
npm run check
node tests/retrieval-benchmark.mjs
```

There are no extra npm dependencies. GitHub Actions runs the tests on Node.js 22 and 24.
