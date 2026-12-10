# Companions and continuous chat

Companion chat uses native DSH sessions and the RiverMemo V5 integration introduced on 27 November 2026. See the [session implementation record](../developer/dsh-native-companion-refactor-2026-11-09.md) and the [memory integration notes](../../resources/vcp-memory/INTEGRATION.md).

## Start

Install an official DSH runtime in Launcher and choose one shared execution instance. Companions share its native configuration while keeping separate workspaces and topic Sessions. Chat requires the DSH Host. Configure the companion model in Model settings. Enter sends; Shift+Enter inserts a line.

Chats, memories, task ownership, Worker sessions and task directories remain separate. Disabling one companion pauses only its tasks and leaves the shared Host available to everyone else. Existing tasks retain their original instance when the shared selection changes, including tasks from older private environments; those environments are retained without merging credentials or plugins. Upgrading the shared instance preserves its identity, home, account configuration and plugins, with a snapshot and rollback on failure.

Companion data does not require an asset library. Missing model or runtime configuration produces a real error while saved messages remain readable.

On Windows, holding **Alt** alone for about 0.2 seconds during a connected video call starts voice input. Release it to transcribe locally and send to the companion on that call. This also works in desktop pet mode or with another application in focus. Ending the call cancels pending voice input. Outside a connected call, use the voice button in the chat composer.

## Companion modes

Open **Companion settings** during a video meeting or from the desktop pet. The default, **Daily company**, periodically samples the screen. When computer audio is available, a local speech detector switches to short video recordings as soon as it hears speech in the computer output. A spoken explanation can trigger a recording even while the same slide stays on screen. The microphone is controlled separately by the call.

If you quit the app with companion mode on, the next launch reconnects to the same companion and resumes the same mode. Pausing or ending companion mode, or hanging up, keeps it off on the next launch.

On Windows, the app remembers the desktop pet window separately. If you quit with the compact avatar visible, it reopens for the same companion on your next launch, even with capture off. Returning to the meeting scene, closing the pet window, or hanging up keeps the pet closed on the next launch.

After each clip, local speech recognition prepares a transcript with start and end times. Longer discussions can span multiple clips. At its regular review time the companion can look through frames, read the transcript and check published direct-chat messages. It chooses what to read, uses VCP context and can look up earlier memories before writing in its own voice.

Open **Memory → Companion learning** in the companion's direct chat to view screen captures, recordings, frame sheets and timestamped transcripts. During a meeting or from the desktop pet, **Companion settings → Observation records** opens the same material. The status bubble shows the current activity. Journal counts are available in the workspace.

**Drafted** counts intervals with a saved journal entry. **Undrafted** includes the interval currently being collected. Expand **Preliminary review** to see smaller groups and excerpts as they become available. Formal review usually becomes eligible 45–90 minutes after the interval starts. Pending transcription and an active conversation can postpone it.

When an interval is due, writing starts after two quiet minutes following the companion’s foreground conversation. You can keep using your computer. Sending a message interrupts background writing, which resumes from its saved progress. An existing draft can finish indexing as soon as foreground work releases the memory service.

The companion uses your stated goals, annotations and the interval’s observations to decide whether to leave a suggestion. For example, if you asked to revisit part of a tutorial, it can note the relevant time for your next conversation. An interval containing only blank or uninformative repeated material can finish with no journal entry. Its sources remain available for their usual retention period.

In **Companion workspace**, pick a date and interval, then select a source card to filter frames, recordings, timestamped speech or chat messages. Open a screenshot or a frame sheet and select **Actual size** to read small text. Open the original recording to play it, seek or switch to full screen. Frame sheets give a quick overview of the clip. **Audio transcripts** lists the time within each recording and the corresponding local time.

Before formal review starts, use **Manage record** to annotate, correct speech recognition, exclude material or remove a record. To queue the current interval for review, choose **Review this interval**. The background worker waits for its recordings to finish transcribing and uses your changes. Source edits close when formal review starts. In **Journals and reviews** you can trace an entry to its interval, edit it in VCP or withdraw it. Raw media, utterances and preliminary excerpts stay in the local observation store. The final journal entries and daily reviews become long-term companion memories.

To see a journal being written, open the companion's DSH instance and select the workspace bearing its name. Find the interval journal or daily review by date. When writing ends, the session retains the outcome and the names of tools used. Read the finished entry and check its indexing status in **Memory → Companion learning → Journals and reviews**. Organizing, dreaming over or reviewing existing journals also creates a named session in that workspace.

During a hands-free lecture, ongoing speech keeps Daily company active through keyboard and mouse inactivity. A one-minute grace period covers short breaks. Locking the screen, putting the computer to sleep or chatting with the companion pauses screen and system-audio capture.

Choose **In the moment** for live company. Speech in the computer output triggers recording here too. The companion decides whether to speak at its usual heartbeat. The heartbeat timeline in Companion settings includes the last three days of recording transcripts. Connecting a desktop video call opens a dated meeting topic in the direct chat. Its first message or live interaction creates a session in the companion’s DSH workspace. Switching to the desktop pet keeps that session, including its conversation history, connected tools and access to the companion’s VCP memory.

**Companion learning** opens at the latest recorded day. Choose from the seven most recent recorded days or use the calendar to visit earlier dates. **Memory → Journal** also lists the finished entries. A daily review draws on entries for that date. Daily company keeps original video for one hour after processing. The workspace shows when playback expires. After an entry is saved, its images can be cleared after an hour and its transcripts after seven days.

The application continues transcribing and reviewing saved material after the meeting ends or the desktop pet closes. If you fully quit the application, it picks up pending work the next time you open it. Collecting new screen or audio material requires starting companion observation in a meeting or the desktop pet.

## Conversations, topics and native tasks

The chat is a frontend and deterministic router. The selected companion's native DSH Session is the task's main agent; contacted companions and native subagents execute its assignments. There is no additional Router Agent or application Agent Loop.

The chat header defaults to **All topics**. Messages appear in chronological order and switching topics preserves your reading position. Choose **Current topic only** to show just the messages from the topic selected above the composer. Each chat remembers your choice. **Chat history** searches across topics. After locating a message, use **Back to latest** to return to your chosen view.

Select **New topic** above the composer to start a separate DSH session with your next message. Select an earlier topic by name to continue with its context. **Compact** invokes the selected native session’s `/compact`. In a group, choose which companion to compact.

The topic picker initially shows six recent topics, with pinned topics first and the rest ordered by latest activity. **All** and **Favorites** show twelve topics per page and support fuzzy search with gaps; separate multiple keywords with spaces. Each row's **…** menu offers pinning, favorites and renaming. Renaming also updates that topic's native DSH sessions; a clock marks pending synchronization. Favorites search is restricted to saved favorites.

While work is running, new input appears in the queue above the composer. It normally starts a new topic after the task finishes, or continues another explicitly selected topic. **Steer** delivers the queued message and verified attachments to the current native task at its next input boundary. Unknown deliveries retain their stable receipt; they are never silently replayed as new work. Confirmed non-admission restores the queue.

While work runs, necessary progress, question and continuation controls appear outside the reply bubble. A completed bubble contains only the last committed body, a sticker group and attachments. Intermediate bodies, sticker captions and completed execution counters are hidden. Standalone sticker exchanges remain supported. Uploads reach DSH as verified absolute paths. Native `present` deliveries become real chat attachments for preview and saving. Stopping work does not undo completed external effects.

**Stop** interrupts execution and preserves progress. Once DSH confirms the stop, **Continue execution** reconnects the original task and topic Session without typing or sending another message. Switching topics or restarting the app preserves this control. An interrupted result is not recorded as a completed diary entry. If a later message has already progressed in the same topic, continue from that latest reply instead.

In a companion chat, choose **Apps → Cabin World** to open the built-in game. While the topic is connected, each new turn, queued task, and steering message automatically reads the resident's latest location, weather, and recent activities. The companion can also take walks or use furniture when it suits the conversation. Each companion has a resident shared across their topics. Chat continues if the game closes. Select **Cabin World** again to reconnect, or remove the chip above the composer to disconnect the topic. Your game save is kept.

## Memory

Talk to the companion as usual. For example, agree on a meeting place for Saturday in one topic. Once the companion has recorded the plan, asking “Where are we meeting on Saturday?” in a fresh topic of the same chat triggers recall automatically. Each companion keeps a separate memory for each audience. Indexing and retrieval use the bundled multimodal model and require no VCP installation or memory API key. Diary writing, summaries and dreams use the chat connection already configured in Model settings.

Development profiles retire the old experimental memory once. A topic that previously sent experimental diary text to the model keeps its chat window and opens a fresh model session for subsequent messages. Your new diaries and visible conversation history persist across restarts.

Open **Memory** from the chat toolbar to enter the selected companion's **Memory workspace**. **Journal** lists notes and tags by page; select a note to read its full text. You can save a new note, edit a note, or select related notes and write an organized version. Originals are archived after the new note is confirmed available for recall. The brain can also search, inspect historical fragments, write and forget. The companion decides during conversation which experiences to record. Each diary file carries its author and tags. The workspace shows its indexing status.

**Try recall** offers three ways to search. **Passive recall** shows which diary entries VCP would bring into a turn for a single question. Ordinary chat also uses the topic history. **Semantic search** uses LightMemo to find related entries and shows the order and scores the engine supplies. **Original keywords** uses DeepMemo to show matching chat excerpts with their topic, speakers and surrounding messages. The workspace displays measured search times and keeps recent checks within the selected companion and audience. Trying a query does not write a diary entry.

Open **Organization & dreams**. The left column contains **Plan organization**, **Dream candidates** and the task list; expand **Background schedule** only when you need its settings. The right column starts with the selected task and its content. Each column scrolls separately, so expanding settings does not displace the reading area. Floating feedback does not push content down; use task status and actual receipts to confirm completion.

Dreams sample diaries across the current audience’s entire collection and follow their associations into earlier entries. Manual organization can work in batches. Use **Continue with the next batch** when available. The page identifies sources that have changed or been withdrawn.

In the Memory workspace, select **Health scan**, **Organize**, **Event tracking** or **Deep clean**. A health scan produces a read-only report. Event tracking can append a sourced status annotation to an earlier diary. Deep cleaning requires your confirmation and covers the current companion and audience. Dream proposals have a separate entry.

Ordinary diary organization follows MemoMaster. New companions have model review enabled. An independent review checks the original entries, dates, authors, quotations and reasons for archiving before applying a change. You decide uncertain cases and can turn model review off to review every candidate yourself. Dream proposals always require your approval. A saved dream insight carries an explicit label.

Organization and **Archive redundant notes** retain the originals as read-only notes for full-text reading. Archiving removes old notes from recall; it is different from forgetting and does not withdraw independent facts from the same source. **Source changed** means you should check the source again. **Outcome unconfirmed** or **Partially completed; verify** means completion has not been confirmed. A generated plan or an approval alone does not mean the write succeeded.

Daytime use is enough for automatic maintenance. Once a new or edited diary is indexed, the app records which companion and audience have work pending. The companion can start a dream after about two minutes without input, once its foreground turns have finished. Typing or sending another question gives chat priority. Pending work survives a restart or a computer sleep. Several missed nights create a single catch-up opportunity.

If a long absence puts all eligible entries outside the native dream sampling range, the companion reads the outstanding diary versions in batches and looks up related entries. The organizer groups incoming entries by their original month and finds related entries across months. New entries have a 30-day settling period before redundancy checks. Opening the app after that date gives the companion another opportunity to check them while idle. One batch merges or archives up to 20 originals. A long event can produce a Chronicle for its history and a Crystal for insights, linked by a shared event tag.

At night, AgentDream checks every 15 minutes between 01:00 and 06:00 local time. Each eligible companion has a 60% chance of dreaming on a check. Daytime and nighttime dreams share an eight-hour cooldown after success. You can turn off automatic maintenance or start a plan manually.

You can send another question while a companion is dreaming, writing a diary or building an index. If recall takes too long, the companion answers with the context already available. That turn may miss an older memory. Queued diary writes retain the text, tags and sources and can finish after a restart.

In groups, first choose the companion whose memory you want to view. Forget withdraws the note and related sources from use and isolates prior active context. Affected replies or tasks can stop. Queued diary writes check whether their sources are still available before they proceed.

“This memory has been withdrawn from use” does **not** mean original messages, backups or DSH cold logs were physically erased. Historical text can remain visible. Recall is selective and can miss or misinterpret facts; ask for source lookup when accuracy matters.

## Character growth

Each of the 16 built-in companions has its own starting persona. The first upgrade replaces the old template library. Custom companions start from their current description. Use the name at the top of **Character card → Growth** to find and switch companions. The panel opens on active traits and shows how each affects behavior. Select History to trace a trait from its earlier tendency through changes and independent checks. Search the profile or filter by direction or turning points. **View persona** shows the seed and current direct-chat persona, and **Manage settings** opens the template editor. **Read original source** opens the accessible message, shared work details or VCP diary. Saving different template text starts a new lineage. Switching back resumes the latest lineage for that template.

Chat and indexed VCP interval diaries can provide evidence for changes in self-concept, outlook, social attitude, emotional responses, voice, principles, taste or aspirations. A new trait identifies an earlier tendency, the current tendency, and how it affects similar future situations. VCP handles experiences and personal information.

Each persona copy holds up to eight active traits across its conversations. At capacity, the companion can revise or release a specific trait. Two independent confirmations establish a trait. Further use of the same established trait creates no confirmation entries. Free-text traits apply in their original audience until shared. Established, predefined habits can carry across audiences. Earlier versions and views from before the upgrade remain accessible in History. Undo restores the latest valid state of that position. Withdrawing evidence retracts the affected entries and their descendants.

## World

Open World scene from a world channel. The position map and Three.js scene use the same host-owned coordinates, routes, occupancy and activities. Click the map or double-click the 3D floor to move along a valid path. Use the garden/home buttons to travel through portals and select furniture to interact. WebGL failures return to the position map.

World events go to actual co-located observers. Other companions cannot enter private homes. Known art IDs use their corresponding sheets; new companions currently show their own name markers. Physical “at the computer” does not prove a DSH task ran.

## Limits and recovery

Saved messages, events, tasks and physical state recover on restart. Uncertain delivery keeps its native event ID instead of creating another execution. The application does not invent activity while closed.

DSH owns context compaction; VCP provides sourced memory and history recall. Failed summarization retains prior history. Continuous conversations do not guarantee perfect recall or constant latency.

The context meter above the composer shows the selected topic's native DSH session occupancy in real time. Switching topics switches to their independent readings. In groups, select a companion to inspect its own session. A new topic displays “Pending” until native statistics are available. It never borrows the previous topic's usage.

Open the meter for current usage and model capacity, estimated system/tool/message composition, latest request input and collapsible cumulative session usage. You can compact the session or start a new topic there. The readings use DSH's native projections; cumulative usage and estimated composition are separate from current occupancy. Disconnected readings are labelled as saved statistics and refresh after reconnection, conversation changes or compaction.

The former independent world windows, relationship/routine simulation, calendar and life-simulation growth dashboards are retired. Memory dream candidates are available as described above. QQ/WeChat, phone gateways and broader simulation remain future work. See the [runtime guide](../developer/superagent-bot-runtime-guide.md) for implementation and verification boundaries.
