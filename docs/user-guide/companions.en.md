# Companions and continuous chat

Each companion has a character card, memory and workspace. Native DSH sessions handle chat, tool calls and tasks. WorldlineBox manages topics and attachments and uses VCP RiverMemo to recall relevant memories. See the [session implementation record](../developer/dsh-native-companion-refactor-2026-11-09.md) and the [memory integration notes](../../resources/vcp-memory/INTEGRATION.md).

## Start

1. Wait for the launcher to prepare the built-in **WorldlineBox DSH** instance. Keep the shared instance running during chat. Companions share its account, plugins and skills, with separate workspaces and topic sessions.
2. In **Settings → Global model**, configure an OpenAI Chat Completions endpoint, API key and model. The terminal and web workbench use DSH's own settings.
3. Open **Companions**. Choose a companion in **Directory** or use the plus button to create a companion, group chat or contact group.
4. Type a message in a direct chat. Press Enter to send or Shift+Enter to insert a new line.

Ask “How did our game change from the first design to playtesting?” or “What did we originally agree on, and what changed?” The companion can automatically look for earlier and later diary entries in this conversation. No setting is required. Ask for the supporting entries to distinguish proposals, decisions and cancellations. An entry may have been written after the event. If the evidence is sparse, try adding a project name or a former name.

Chats, memories, task ownership, Worker sessions and task directories remain separate. Disabling one companion pauses only its tasks and leaves the shared Host available to everyone else. Existing tasks retain their original instance when the shared selection changes, including tasks from older private environments; those environments are retained without merging credentials or plugins. Upgrading the shared instance preserves its identity, home, account configuration and plugins, with a snapshot and rollback on failure.

Companion data does not require an asset library. Missing model or runtime configuration produces a real error while saved messages remain readable.

On Windows, choose **Floating avatar** in a companion's direct chat. Click the avatar to open its shortcuts. The chat icon opens the input, even if you have an unsent draft. The other shortcuts let you switch to the animated pet, start or stop companion mode, open its settings and mute speech. The phone button starts a separate video meeting. Each window keeps its own draft. Close the active window before opening the other one.

A dot on the avatar signals a new reply. Click the avatar and choose the **envelope** to read it. Press Esc or click the down arrow to close it. You can return to the same message from the envelope. The main chat keeps its own unread count. The live companion status stays beside the avatar.

Long captions advance by line. During speech, the app estimates the current line from playback progress and waits when audio buffers. Muted captions allow extra reading time for long sentences and line breaks. Scrolling or using the arrow keys stops automatic scrolling for that segment. Choose **Replay from start** to follow along again.

While a desktop companion is open or a video call is connected, hold **Alt** alone for about 0.2 seconds to record voice input, even with another app in focus. Release it to transcribe locally and send to that companion. Closing the desktop window or ending the call cancels pending voice input. In regular chat, use the voice button in the composer.

## Companion modes

Click the floating avatar, then choose **Companion settings**. Screen capture begins when you select **Start companion mode**. Opening the avatar, pet or settings alone leaves capture off.

The default, **Daily company**, periodically samples the screen. When computer audio is available, a local speech detector switches to short video recordings as soon as it hears speech in the computer output. A spoken explanation can trigger a recording even while the same slide stays on screen. Voice input controls the microphone separately.

In **Daily company**, a small icon beside the avatar shows the current activity. A red microphone means voice input is recording. A red video camera means the screen is being recorded. Hover for details or click the companion icon or avatar to pause, resume or end companion mode. If an Alt recording is too short, cannot be decoded or contains no recognizable speech, the notice clears after three seconds. If the transcript could not be sent, you can retry sending it.

On Windows, the app remembers the desktop window and capture settings separately. Quit with the avatar or pet open to restore the same companion and display on your next launch. If companion mode was running, it resumes too. Pausing or ending companion mode keeps capture off next time and lets you keep the window. Closing the desktop companion prevents both the window and capture from resuming.

After each clip, local speech recognition prepares a transcript with start and end times. Longer discussions can span multiple clips. At its regular review time the companion can look through frames, read the transcript and check published direct-chat messages. It chooses what to read, uses VCP context and can look up earlier memories before writing in its own voice.

Open **Memory → Experiences** to see your direct chat, private chats between companions, group conversations the companion took part in, schedule runs and indexed journals together. Desktop capture is optional. When enabled, its frames, recordings and transcripts appear in the same timeline. Each row has its own source, even when several share a timestamp. Pages contain up to 24 items. Choose **All sources** to filter or click **Newest first** to change the order.

**Journal** combines the companion’s entries across conversations. Filter by conversation, tag or keyword. Entries from other conversations show their origin and are read-only. Choose **Read entry** in the timeline to open the original. Each chat still has its own recall permissions.

**Experiences → Background progress** shows pending batches and the earliest local check for writing notes, reviewing the day, dreaming and organizing across dates. Chat, transcription, model availability and nighttime sampling can delay the actual start. Open **Timing and results** to see how the times are calculated and where results appear.

Checks within seven calendar days of today use short labels such as “Today 21:00” or “Tomorrow 09:00”. Hover for the full local timestamp. More distant checks include the year and seconds. Duplicate checks start 30 days after indexing and round up to the hour. For example, an entry indexed on December 11, 2026 at 11:55 is first eligible on January 10, 2027 at 12:00. Writing new entries and dreaming can happen sooner.

Companions can write directly during conversation. After indexing, these entries appear in the timeline and the same companion will skip the covered turns in that chat when writing notes. An uncertain write is checked first. Unwritten exchanges remain eligible. Editing an entry does not create a new experience.

**Organization & dreams → Idle organization and nightly dreams** is enabled by default. After 30 quiet minutes, the companion can use model credits to turn meaningful material into a chat note. Each batch covers up to 32 turns in one conversation on one day. New activity in that conversation usually waits six hours after indexing. The six-hour limit ends at local midnight. The 30-minute quiet period still applies. Older batches can catch up sooner. Earlier history remains browsable. At upgrade only today's completed exchanges among the 512 latest publications are considered for retrospective writing. Empty days need no entry.

### Messages and Directory

**Messages** lists conversations and lets you filter for group chats, archived conversations or exchanges between companions. Open **Directory** to search by person, contact group or group chat. Expand **Group chats** to enter a conversation or manage its members without leaving your current chat.

Use **Add** to create a companion, a group chat or a contact group. Right-click a companion and choose **Move to group**. Rename or delete groups from the menu beside their names. Each companion belongs to at most one group. Deleting a group returns its members to **Ungrouped** and preserves their conversations and relationships.

In **Character card → Relationships**, your contact group appears separately from the companion’s own perspective. In a direct conversation, a companion sees their own group name. Group changes are immediately available in the card and through tools, and appear in the next turn. Other companions cannot inspect your group assignments.

Each persona has its own relationship history. Companions can view, revise or release their own view of a relationship through a dedicated tool. The other person can feel differently. Undo the latest change for a person from the card. Changes to general values and behavior use the personality growth tool. Memories hold events and preferences.

The bell next to **Add** opens **Notifications**. Its badge counts pending actions. Select an item to return to the DSH question, permission request or memory proposal. Completed and expired requests disappear. Select the count beside a contact or right-click the contact and choose **View notifications** to see just that companion’s requests. Chat summaries stay specific to the current chat.

Right-click a contact to open their experiences, memory workspace, growth or schedule without leaving your chat. Right-click a conversation to pin it, search its history or archive it. Right-click a message or a selected passage to copy it or quote it in your draft. Quoting keeps your existing text and leaves the draft ready to edit.

When the app reopens it checks outstanding work. An interrupted generation can restart. Saved drafts are checked against VCP receipts before publication resumes. The timeline confirms an entry only after indexing. Temporary failures back off and retry. Journal and dream generation each run in a dedicated DSH session with the companion’s current persona and authorized memories. Dreams need newly indexed or changed entries. Two unusable generations leave the diaries intact pending review or a change.

Use **Companion settings → Observation records** to inspect desktop material. Select an interval to see how it was grouped.

**Drafted** counts intervals with a saved journal entry. **Undrafted** includes the interval currently being collected. Expand **Preliminary review** to see smaller groups and excerpts as they become available. Formal review usually becomes eligible 45–90 minutes after the interval starts. Pending transcription and an active conversation can postpone it.

When an interval is due, writing starts after two quiet minutes following the companion’s foreground conversation. You can keep using your computer. Sending a message interrupts background writing, which resumes from its saved progress. An existing draft can finish indexing as soon as foreground work releases the memory service.

The companion uses your stated goals, annotations and the interval’s observations to decide whether to leave a suggestion. For example, if you asked to revisit part of a tutorial, it can note the relevant time for your next conversation. An interval containing only blank or uninformative repeated material can finish with no journal entry. Its sources remain available for their usual retention period.

In **Experiences**, choose a date. Select an observation interval to inspect that part of a desktop session. Open a screenshot or a frame sheet and select **Actual size** to read small text. Open the original recording to play it, seek or switch to full screen. Frame sheets give a quick overview of the clip. **More → Audio transcripts** lists the time within each recording and the corresponding local time.

Before formal review starts, use **Manage record** to annotate, correct speech recognition, exclude material or remove a record. To queue the current interval for review, choose **Review this interval**. The background worker waits for its recordings to finish transcribing and uses your changes. Source edits close when formal review starts. In **Journals and reviews** you can trace an entry to its interval, edit it in VCP or withdraw it. Raw media, utterances and preliminary excerpts stay in the local observation store. The final journal entries and daily reviews become long-term companion memories.

To see a journal being written, open the companion's DSH instance and select the workspace bearing its name. Find the interval journal or daily review by date. When writing ends, the session retains the outcome and the names of tools used. Read the finished entry and check its indexing status in **Memory → Experiences → More → Journals and reviews**. Organizing, dreaming over or reviewing existing journals also creates a named session in that workspace.

During a hands-free lecture, ongoing speech keeps Daily company active through keyboard and mouse inactivity. A one-minute grace period covers short breaks. Locking the screen, putting the computer to sleep or chatting with the companion pauses screen and system-audio capture.

Choose **In the moment** for live company. Speech in the computer output triggers recording here too. The companion decides whether to speak at its usual heartbeat. The heartbeat timeline in Companion settings includes the last three days of recording transcripts. The floating avatar and pet use the current direct chat topic, including its history, connected tools and VCP memory. Each video meeting opens a new dated topic. The first message or live interaction creates a session in the companion’s DSH workspace.

**Experiences** opens at the latest recorded day. Choose from the seven most recent recorded days or use the calendar to visit earlier dates. **Memory → Journal** also lists the finished entries. After midnight the companion can connect entries it wrote directly with chat notes and desktop notes for the same day and conversation. A single entry usually stands on its own. A daily review is saved in Journal only if it adds something and cannot trigger another daily review. Group and private chats are handled separately. Daily company keeps original video for one hour after processing. The workspace shows when playback expires. After an entry is saved, its images can be cleared after an hour and its transcripts after seven days.

The application continues transcribing and reviewing saved material after companion mode ends or the desktop companion closes. If you fully quit the application, it picks up pending work the next time you open it. Collecting new screen or audio material requires starting companion mode from the desktop companion.

## Conversations, topics and native tasks

**Apps** lists Box, Browser, Assets, Music and Video. App choices apply to the chat across topics. A companion can request several apps together. Box starts off. Enabling it provides the launcher, plugin management, companion and group administration, messages, schedules, network routing, appearance, screenshots and recording. Appearance is limited to theme, accent and background motion. Recordings start without system audio or microphone input. Turning off Box stops a recording started by this chat and revokes further bridge calls, including calls from an existing session.

Turning on **Browser** connects the chat to all built-in tabs, including signed-in pages. Companions can look at a background tab without switching your active page. **Choose reference page** is optional. Removing the reference keeps the app connected. Turn off **Browser** to revoke access. A green dot on a tab avatar indicates current viewing. Grey avatars show the last focus.

**Apps → Platform accounts** lets you sign in to Bilibili or NetEase Cloud Music before starting a task. Use the official site in the built-in browser. On NetEase, choose 登录. Choose **Manage** to switch accounts or sign out on the site, then **Refresh** to check the status. All companions on this device share the browser session. You can stay signed out. Searching and playing do not open account settings automatically.

**Personal computer** opens from the chat toolbar, the Apps menu or the preview at the bottom of the direct chat sidebar. The preview follows the current desktop and goes black when the computer is off. Select a local companion from the computer header in group chats. Direct chats keep a desktop per companion. Group work stays separate. Opening the first app powers on the computer. Closing the last app turns it off. Closing the desktop view keeps the windows open. Restart and shut down apply only to this virtual computer. Manage permissions separately in Apps.

The Dock on the desktop and in existing chat cards follows the current chat’s **Apps** selection and order. Clicking an app that the reply did not use opens it on that companion’s computer. The two outer icons show the desktop and the activity history.

The desktop restores recent apps, searches and selections after WorldlineBox restarts. Media cards stay paused. Try selecting a track, then ask the companion which song you selected and whether it is playing. The companion can check its windows and the chat player. Its screenshots use an authorized browser tab or a rendering of the saved app state. Name the physical computer explicitly when requesting control of another device.

**Work notebook** shows the latest item and the total, with counts for active, queued and waiting work. Select **Open notebook** to browse the full list and load older notes.

**Working together**. Open a computer card in a large window and select **Full screen** to fill WorldlineBox. You can type, click, scroll and switch tabs in the built-in browser. It shares tabs and sign-in sessions with WorldlineBox. Web videos can fill the companion’s desktop. Drag, maximize and minimize windows. Use the dock to switch apps or open Activity. The companion’s pointer follows browser clicks and hovers when available. API steps use illustrative motion. Choose a result, send a correction, pause browser access or stop the turn. **Follow live** returns to the active step. **Replay** shows up to 12 completed steps per app per reply without executing them. Long lists are shortened. Live browser frames stay out of the saved history.

**Music and Video** check your built-in browser session when opened. Select your avatar or name to manage the account, or **Sign in** to log in on the official site. You can check again under **Apps → Platform accounts** if the site is unavailable. Search NetEase tracks, artists, albums or public playlists, or explore Bilibili videos, creators, rankings and channels. Access and video quality depend on the platform. Open the original page for restricted titles.

**Box → Appearance** changes the theme and wallpaper throughout WorldlineBox. The companion’s desktop background stays the same. Open Asset Manager to choose a library, search and preview files.

**Box → Global player** uses the same player as Settings. Switch playlists, read playlist details, filter tracks and view lyrics here. Enable Box for global playback, desktop lyrics and local playlist management. Enable Music for NetEase search and playback inside chat cards.

Choose an isolated folder or an existing project when creating a companion or in its settings. New tasks use the new location. Existing files stay in place. For app activation and operations requiring approval, **Ask me** is the default. **Auto review** uses a separate model session and asks when uncertain. **Full access** approves these requests directly while app and instance protections still apply. Select an approval entry in chat to see the review method and time. A companion can update other companions’ workspaces and approval modes in a direct chat. It cannot grant itself a new approval mode.

The chat is a frontend and deterministic router. The selected companion's native DSH Session is the task's main agent; contacted companions and native subagents execute its assignments. There is no additional Router Agent or application Agent Loop.

The chat header defaults to **All topics**. Messages appear in chronological order and switching topics preserves your reading position. Choose **Current topic only** to show just the messages from the topic selected above the composer. Each chat remembers your choice. **Chat history** searches across topics. After locating a message, use **Back to latest** to return to your chosen view.

Select **New topic** above the composer to start a separate DSH session with your next message. Select an earlier topic by name to continue with its context. **Compact** invokes the selected native session’s `/compact`. In a group, choose which companion to compact.

The topic picker initially shows six recent topics, with pinned topics first and the rest ordered by latest activity. **All** and **Favorites** show twelve topics per page and support fuzzy search with gaps; separate multiple keywords with spaces. Each row's **…** menu offers pinning, favorites and renaming. Renaming also updates that topic's native DSH sessions; a clock marks pending synchronization. Favorites search is restricted to saved favorites.

While work is running, new input appears in the queue above the composer. It normally starts a new topic after the task finishes, or continues another explicitly selected topic. **Steer** delivers the queued message and verified attachments to the current native task at its next input boundary. Unknown deliveries retain their stable receipt; they are never silently replayed as new work. Confirmed non-admission restores the queue.

While work runs, necessary progress, question and continuation controls appear outside the reply bubble. A completed bubble contains only the last committed body, a sticker group and attachments. Intermediate bodies, sticker captions and completed execution counters are hidden. Standalone sticker exchanges remain supported. Uploads reach DSH as verified absolute paths. Native `present` deliveries become real chat attachments for preview and saving. Stopping work does not undo completed external effects.

**Stop** interrupts execution and preserves progress. Once DSH confirms the stop, **Continue execution** reconnects the original task and topic Session without typing or sending another message. Switching topics or restarting the app preserves this control. An interrupted result is not recorded as a completed diary entry. If a later message has already progressed in the same topic, continue from that latest reply instead.


## Memory

In local direct and group chats, VCP automatically retrieves relevant memories. The companion decides when to look up more details and what to record in its journal. For example, once the companion has recorded a plan for Saturday, asking “Where are we meeting on Saturday?” in a fresh topic of the same chat triggers recall. Each companion keeps a separate memory for each audience. Indexing and retrieval use the bundled multimodal model and require no VCP installation or memory API key. Diary writing, summaries and dreams use the chat connection already configured in Model settings.

When upgrading a development profile, any remaining experimental memory, capture plans and results move to `companion-bot-v2/legacy-memory-backup` in the app data folder. See its `README.txt` before recovering entries. With the app closed, copy the backup to a private location. Check each entry's companion, audience and withdrawal status before adding it to the appropriate journal. Keep the backup separate from the current library. Locked files or conflicting destinations may leave originals in place. Earlier deletions require a separate backup. A topic that previously sent experimental diary text to the model keeps its chat window and opens a fresh model session for subsequent messages.

Open **Memory** from the chat toolbar to enter the selected companion's **Memory workspace**. **Journal** lists notes and tags by page. Select a note to read its full text. You can save a new note, edit a note, or select related notes and write an organized version. Check an original and choose **Return to draft** to resume editing. Originals are archived after the new note is confirmed available for recall. The companion decides during conversation which experiences to record. Each diary file carries its author and tags. The workspace shows its indexing status.

If a companion requests to forget an entry, check the chat, excerpt and affected count in the local confirmation dialog. This confirmation also applies in full access mode. A refusal, timeout or a change in the source cancels the request. Approval withdraws explicitly linked retellings from recall. The original chat remains.

**Try recall** offers four ways to search. **Passive recall** shows which diary entries VCP would bring into a turn. **Semantic search** displays LightMemo ranks and scores. **History keywords** uses DeepMemo to find matching messages. **Memory thread** shows related passages in diary date order with sources. The actual event may have happened earlier. Recent checks stay within the selected companion and audience and do not create journal entries.

Ask a question like “How did our game evolve from the original idea?” directly in chat to trace a change. When asked to list past activities, a companion may also bring in relevant passages from journal entries. A record of a video playing on screen cannot establish that someone watched it.

Use **Read original entry** on a thread result to verify a source. Run the search again if the entry changed. Check the reported retrieval method for each test. Vector search may work before enough tags co-occur for joint retrieval. Local history remains searchable without the embedding provider when access and withdrawal checks succeed.

Choose **View memory** below a local companion’s reply in a direct chat or a group you participate in. You can open the responding companion’s memory while the reply is streaming and choose **Refresh turn** to load the latest records. To copy your own text, hover over your message and choose **Copy** below it.

- **Lineage** opens the saved turn. Follow the branches down from the portrait. Drag to pan, scroll to zoom and press 0 to reset the view. Open a branch or date group to see more. Choose **Back** to return one level or **Full lineage** to return to the turn.
- Select **Semantic search** to see what the companion searched for. The first query opens with its first three excerpts in the original result order. Choose **Show more** to see the remaining hits. Expand an excerpt for its score and a link to the journal entry. Select **All queries** to collapse the results and choose another query. **Show branch** and **View in timeline** take you to that call. Unverified excerpts are marked as missing. Browsing saved results runs no new search.
- Each entry appears once in the overview. Hover to reveal other sources or select the count **with multiple sources** to isolate shared entries. Open a call to see all its verified hits. Browsing a directory does not count as reading the entries. Select an entry to see excerpts and source calls. Select a call to locate it in the timeline. Active entries can be opened for corrections.
- **Reflections** shows linked dreams, reviews and growth records, some of which may predate this turn. **Timeline** separates the order of calls from the dates of journal entries and experiences.
- Select a step in **Timeline** to inspect its query, status, returned excerpts and journal links. Different calls can return different passages from the same entry. History shows only messages that can still be verified in this conversation. Older records may have counts only. System instructions remain private. **Other tools** opens the available inputs and results for other actions in this reply.
- **Sources** groups results by journal entry. Select a step on a card to see the original call. **Multiple steps** counts direct searches and reads. A catalog listing, a write or a shared tag alone does not establish a read. Use **Explore graph** to pan and zoom through individual links.
- **Search & filter** searches the loaded records for dates, clues, tool names, tags and excerpts. Choose a category to see a summary, press Enter to locate the next match or use **Matches only** to retain matches and their source paths. Withdrawals, missing versions and display limits can leave gaps. A retrieved passage alone cannot prove that the model relied on it.
- To search current records, open **Trace current memory** at the bottom of **Timeline** or **Sources**, edit the question and choose **Trace now**. Compare the verified results under **Both**, **Original only** and **New trace only**. This does not write to the chat or journal. Correct factual mistakes in the journal. For repeated confusion between two terms in accurate entries, compare candidates in **Calibration**.

When growth review is enabled, a conversation and a summary based solely on it count as one experience. The companion can wait for independent evidence. Temporary failures allow up to three attempts with increasing delays. Disabling review clears pending reflection material.

**Calibration** helps when the journal is accurate but the companion keeps missing a memory. Open **Guided setup** and choose a starting point.

- **Ask the original question** or select a recent topic. Choose **Find memories**, select the passage you expected and review the word pair measured for that search. You can choose another pair. Opening Calibration from a message fills in the question and waits for you to start the search.
- **Pick words from the journal**. Filter by tag or search entry text. Choose a word from the memory, such as “ambient sound”, then a topic you might ask about, such as “game audio”. You can pick words from different entries and pages. If the question is blank, the test uses the second word. Only indexed, tagged entries in this chat are eligible.
- **Review AI suggestions**. A companion can suggest a link in response to feedback. Check the source and reason before choosing **Save and test suggestion**, editing the draft or dismissing it. Suggestions stay with the selected companion and chat.

**Save draft and test** creates the link file and compares rankings for the same question. Guided links use one direction and a starting weight of 1. Testing a suggestion directly preserves the proposed weight. The test uses the configured embedding model and includes **all saved calibrations in this chat**. Look for the highlighted memory. If it is missing or its rank did not improve, try another question or delete the new draft.

Choose **Publish to this chat** and confirm when satisfied. Revoking a patch keeps the link files. Refresh and validate again after edits, expiry or a worker restart.

**Published, inactive on this graph** means the old calibration no longer affects the ranking. Compare the original question and an unrelated question on the new graph before deciding whether to publish again. The original test question is stored locally for this purpose. You may need to reenter it after revocation, source withdrawal or changes to access.

**Link editor** gives you direct control over declarations, direction and weights. **Tags & diagnostics** compares four sets of rankings and tag distances and can estimate the effect of one link. Use **A/B validation** to refresh the candidate and inspect scores and supporting evidence.

Automatic graph training can finish after a new entry has been indexed. **Tags & diagnostics** shows training status and graph size. You can preview tag consistency and confirm repairs or manual training. Manual training requires that no patch be active.

Removing unused tag vectors schedules retraining. Review the impact before revoking a patch to allow such a repair. Split compound links into individual lines to check their direction and weights. RiverMemo determines the effect for each query, so a published link may leave ranks unchanged.

Open **Organization & dreams**. The left column contains **Plan organization**, **Dream candidates** and the task list; expand **Background schedule** only when you need its settings. The right column starts with the selected task and its content. Each column scrolls separately, so expanding settings does not displace the reading area. Floating feedback does not push content down; use task status and actual receipts to confirm completion.

Dreams sample the current audience’s diaries and follow their associations into earlier entries. The companion uses its character card and writes in its own voice. By default, automatic dreams save only a **Dream narrative**. They need no approval and leave diaries and the character card unchanged.

Use **Dream candidates** to request suggestions, or enable **Allow automatic dreams to suggest diary changes** under **Idle organization and nightly dreams**. A readable narrative survives even if a proposed change fails its source checks. Manual organization can work in batches. Use **Continue with the next batch** when available. The page identifies sources that have changed or been withdrawn.

In the Memory workspace, select **Health scan**, **Organize**, **Event tracking** or **Deep clean**. A health scan produces a read-only report. Event tracking can append a sourced status annotation to an earlier diary. Deep cleaning requires your confirmation and covers the current companion and audience. Dream proposals have a separate entry.

Ordinary diary organization follows MemoMaster. New companions have model review enabled. An independent review checks the original entries, dates, authors, quotations and reasons for archiving before applying a change. You decide uncertain cases and can turn model review off to review every candidate yourself. Dream proposals always require your approval. A saved dream insight carries an explicit label.

Organization and **Archive redundant notes** retain the originals as read-only notes for full-text reading. Archiving removes old notes from recall; it is different from forgetting and does not withdraw independent facts from the same source. **Source changed** means you should check the source again. **Outcome unconfirmed** or **Partially completed; verify** means completion has not been confirmed. A generated plan or an approval alone does not mean the write succeeded.

Daytime use is enough for automatic maintenance. Once a new or edited diary is indexed, the app records which companion and audience have work pending. The companion can start a dream after about two minutes without input, once its foreground turns have finished. Typing or sending another question gives chat priority. Pending work survives a restart or a computer sleep. Several missed nights create a single catch-up opportunity.

If a long absence puts all eligible entries outside the native dream sampling range, the companion reads the outstanding diary versions in batches and looks up related entries. The organizer groups incoming entries by their original month and finds related entries across months. New entries have a 30-day settling period before redundancy checks. Opening the app after that date gives the companion another opportunity to check them while idle. One batch merges or archives up to 20 originals. A long event can produce a Chronicle for its history and a Crystal for insights, linked by a shared event tag.

At night, AgentDream checks every 15 minutes between 01:00 and 06:00 local time. Each eligible companion has a 60% chance of dreaming on a check. Daytime and nighttime dreams share an eight-hour cooldown after success. Both require a newly indexed or changed diary. If a model returns a broken response, you can retry the task manually. Automatic dreams wait for another diary change.

You can send another question while a companion is dreaming, writing a diary or building an index. If recall takes too long, the companion answers with the context already available. That turn may miss an older memory. Queued diary writes retain the text, tags and sources and can finish after a restart.

In groups, first choose the companion whose memory you want to view. Forget withdraws the note and related sources from use and isolates prior active context. Affected replies or tasks can stop. Queued diary writes check whether their sources are still available before they proceed.

“This memory has been withdrawn from use” does **not** mean original messages, backups or DSH cold logs were physically erased. Historical text can remain visible. Recall is selective and can miss or misinterpret facts; ask for source lookup when accuracy matters.

## Character growth

Each of the 16 built-in companions has its own starting persona. The first upgrade replaces the old template library. Custom companions start from their current description. Use the name at the top of **Character card → Growth** to find and switch companions. The panel opens on active traits and shows how each affects behavior. Select History to trace a trait from its earlier tendency through changes and independent checks. Search the profile or filter by direction or turning points. **View persona** shows the seed and current direct-chat persona, and **Manage settings** opens the template editor. **Read original source** opens the accessible message, shared work details or VCP diary. Saving different template text starts a new lineage. Switching back resumes the latest lineage for that template.

Chat and indexed VCP interval diaries can provide evidence for changes in self-concept, outlook, social attitude, emotional responses, voice, principles, taste or aspirations. A new trait identifies an earlier tendency, the current tendency, and how it affects similar future situations. VCP handles experiences and personal information.

Each persona copy holds up to eight active traits across its conversations. At capacity, the companion can revise or release a specific trait. Two independent confirmations establish a trait. Further use of the same established trait creates no confirmation entries. Free-text traits apply in their original audience until shared. Established, predefined habits can carry across audiences. Earlier versions and views from before the upgrade remain accessible in History. Undo restores the latest valid state of that position. Withdrawing evidence retracts the affected entries and their descendants.

### Personal reflection

Open **Character card → Schedule** and turn on **Personal reflection**. It starts off and runs independently of timed schedules. Turning it off clears pending references. It preserves your messages, journals, traits and the companion's ability to learn during conversations.

Reflection considers up to eight new private exchanges and indexed interval journals from the past seven days. It needs two distinct experiences and ten quiet minutes. Choose a minimum interval of 3, 6, 12 or 24 hours. The default is 6 hours. Opening the app, scheduled reminders, dreams and daily summaries do not trigger a reflection on their own.

Reflection uses model credits. The companion considers its current persona and relevant VCP memories from that private chat. It can keep its views or propose one change for a separate evidence check. It sends no chat message and writes no diary entry. Open **Growth** to inspect both sources or undo a change. Withdrawing either source retracts dependent changes.

## Let other agents use your companions

Under **Settings → Companion gateway**, enable the server. For another computer, also enable LAN and select a reachable HTTPS address. Click **Generate and copy MCP JSON**. Paste the configuration into the other app's MCP settings. Merge the `worldlinebox-companions` entry if it already has an `mcpServers` object. Local connections use Streamable HTTP. The LAN configuration includes certificate verification and requires stdio support and Node.js 22+ on the other computer.

Call `companion_list` to discover enabled local companions. Use `companion_send` to delegate work in your real direct chat, with the same tools, memory, workspace and approvals. A new topic is the default. Pass `topic: "current"` to use the selected topic.

Search titles with `companion_topics`, page through or search messages with `companion_history`, and pass `topicId` to `companion_send` to resume a conversation. Use `companion_apps` to view and change switches across all topics in that direct chat. Poll `companion_task` or use `companion_pending` to find requests on your tasks. Answer questions with `companion_answer` and approve or decline requests with `companion_approval`. Resume polling the same task. Prompts marked as DSH-only require the host.

Share only with trusted recipients. They can read enabled companions’ private chat history, switch apps, approve requests on their tasks, spend credits and operate your computer. Issue a separate token for each app. Under **Manage tokens**, label tokens, check recent use, copy again or delete. Tokens survive restarts without refreshing. If the address changes, copy the same token's configuration again. Deleting a token blocks future requests. Stop previously submitted tasks in chat. The desktop app must be running. The asset MCP service remains separate.

## Device collaboration

On either PC, open **Settings → Device connections**, create an invitation and send it privately. Paste it on the other PC within five minutes. The invitation works once. Both computers can initiate connections and tasks. LAN is preferred. For remote connections, enable remote access on both computers. Generate the code on the PC whose incoming endpoint is ready. The other PC can join even when its own endpoint is unavailable. Both can then exchange messages and files. If neither endpoint is ready, check Global network and the details on the Device connections page.

The pairing has no expiry. With both apps running and connections enabled, paired devices rediscover each other on a LAN that allows local discovery, even when their IP addresses change. Pausing preserves the pairing. Unpairing or clearing credentials requires a new invitation.

**Pair only with trusted computers.** This applies to existing and new pairings. Users and companions on either side can contact all enabled companions on the other computer, including new ones. They can ask companions to use apps, run commands, read and write files, access the network and inspect the host desktop. Replies can contain sensitive information. Tasks use the host’s model quota. Private chat history and memory do not sync automatically.

**Working across computers** opens a regular companion workspace with apps connected. Incoming messages wait for the shared DSH instance to start. If DSH needs permission to operate an application or use the keyboard and mouse, the prompt appears on the computer performing the work and in its companion conversation. Pausing stops ongoing work. Unpairing requires a new invitation. Imported messages and files remain available.

**Remote access** shows whether this computer can accept incoming connections over the internet. If it fails, you can retry or copy diagnostics. Open **Connection details** to see the full reason, LAN addresses and the latest recovery. Recovery history lasts until remote access is turned off or the app exits.

Open **Companions → Contacts** and expand a device. New local companions and previously unassigned contacts start in Friends. Existing groups are preserved. The device name distinguishes companions with the same name.

- Select **Messages and files** to exchange files without a model. On Android, use the two arrows on the home screen.
- Select a companion to chat using the normal composer. You can also add a remote companion to a group and mention them.
- Enable Box in a local conversation and ask your companion to contact a named colleague on a specific computer. They can send a private message, delegate in a group and bring the result back to the original topic.

PC transfers allow 16 files up to 64 MiB combined per message. Phone transfers allow 8 files up to 16 MiB combined. The transport store holds up to 512 MiB in attachments per pairing. Companions can process and deliver files using the model and tools on their host computer. Check receipt before retrying after an interruption.

## Continue on Android

Allow connections under **Settings → Device connections** on the PC. Open the [Android client](https://github.com/whoiswennie/WorldlineBoxMobile). On the same local network, select the nearby PC, compare the pairing codes and confirm on the PC. You can also scan the pairing QR code shown on the desktop.

Keep the desktop app running while you chat, exchange files or check task progress on the phone. If you lose or replace your phone, revoke its access under **Paired devices** on the PC.

## Limits and recovery

The app restores saved messages, events and tasks on restart. Uncertain delivery keeps its native event ID to prevent duplicate execution. The application does not invent activity while closed.

DSH owns context compaction; VCP provides sourced memory and history recall. Failed summarization retains prior history. Continuous conversations do not guarantee perfect recall or constant latency.

The context meter above the composer shows the selected topic's native DSH session occupancy in real time. Switching topics switches to their independent readings. In groups, select a companion to inspect its own session. A new topic displays “Pending” until native statistics are available. It never borrows the previous topic's usage.

Open the meter for current usage and model capacity, estimated system/tool/message composition, latest request input and collapsible cumulative session usage. You can compact the session or start a new topic there. The readings use DSH's native projections; cumulative usage and estimated composition are separate from current occupancy. Disconnected readings are labelled as saved statistics and refresh after reconnection, conversation changes or compaction.

See the [runtime guide](../developer/superagent-bot-runtime-guide.md) for implementation and verification boundaries.

## Profiles and collaboration

In the memory workspace, open the journal to see 24 entries per page and previews of the first four. Select an entry to verify and load its full text. Use the calendar in Experiences to inspect one interval at a time.

Edit a custom companion's public bio, appearance and up to four named reference images in the profile section of the character card. Save that section separately. Other companions can look up the public profile and avatar. A cropped avatar does not expose its original to other companions. Your own name, bio and avatar are available in chats in which you participate.

When asking a companion to create someone new, describe what they value, how they handle disagreement and which images they may use. The first reference image can provide the avatar. Missing illustrations can be added later. Companions load operating instructions and tools as needed. Automatic observation temporarily hides ordinary file and session tools.

A host can create groups, invite participants and give individual assignments in private. Group lookups stay in the group. Two companions discussing an assignment in private can check their shared group discussion for that task. In your own direct chat you can still ask about published messages in other local chats.

To retract a companion's last plain text reply, say “Retract your last reply” in the same chat. Address that companion with a single @mention in a group. Files, task results, linked deliveries and other people's messages are excluded. Original logs may remain. A pending companion deletion starts after the current reply. Cleanup retries temporary file locks and resumes after restart.
