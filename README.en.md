<div align="center">

<img src="assets/icons/startup-logo.png" alt="WorldlineBox" width="144" />

# WorldlineBox

**DeepSeek Harness (DSH) launcher · AI companions that grow with you · Local digital asset manager**

[Windows download](https://github.com/whoiswennie/WorldlineBox/releases/latest) · [Android client](https://github.com/whoiswennie/WorldlineBoxMobile) · [User guide](docs/user-guide/README.en.md) · [简体中文](README.md)

</div>

WorldlineBox is a local-first Windows app. You can manage DSH instances, work with companions in chat, or use the asset manager on its own to organize images, videos, documents and 3D models.

Each companion has a character card, long-term memories and relationships. Imagine editing an article together. The companion might record the headline you chose in a journal entry. After several projects, it might develop a habit of speaking up when it disagrees and explaining why. You can see which experiences led to that change on the character card and undo it.

## Where to start

| Goal | Open | First step |
| --- | --- | --- |
| Run DSH | [Launcher](docs/user-guide/dsh-launcher.md) (Chinese) | Open the built-in **WorldlineBox DSH** instance and launch the web workbench or terminal. |
| Meet a companion | [Companions](docs/user-guide/companions.en.md) | Configure chat under **Settings → Global model**. Choose a companion in **Directory** or use the plus button to create one. |
| Organize files | [Assets](docs/user-guide/basics.en.md) | Create or open a library, drag in a folder and double-click an item to preview it. |

You can use the launcher and companions without creating a library. Organizing, searching and previewing local files works without a chat model.

## Installation and pairing

### Windows desktop (x64)

1. Download `WorldlineBoxSetup.exe` under **Assets** on the [latest desktop release](https://github.com/whoiswennie/WorldlineBox/releases/latest). Run it to install or upgrade. The accompanying `.sha256` file lets you verify the download.
2. On first launch, WorldlineBox prepares the **WorldlineBox DSH** instance from the bundled DSH and Node.js runtime. Once it is ready, you can use it directly. To switch environments, select another instance in the launcher and set it as the shared execution instance.
3. For companion chat, configure a service that supports OpenAI Chat Completions under **Settings → Global model** and select a model. Send a message in **Companions**. If the header says DSH is stopped, open it and select **Start**.

The installer includes local search and speech recognition components. Chat, some memory tasks and personal reflection use the selected model and may incur charges. The DSH workbench and terminal use DSH's own account and model settings.

### Device transfers and remote companions

In **Settings → Device connections**, generate a one-time invitation on one PC and enter it on the other. Open **Companions → Contacts** to exchange files, chat with a remote companion or add them to a group. With Box enabled, local companions can contact them directly. Pair only with trusted computers. Both sides can ask companions to use apps, run commands, access files and the desktop, and return results using the host’s model quota. See the [collaboration guide](docs/user-guide/companions.en.md#device-collaboration).

### Android client (optional)

The [WorldlineBox Mobile repository](https://github.com/whoiswennie/WorldlineBoxMobile) contains the Android source and instructions. Download the APK from the [latest Android release](https://github.com/whoiswennie/WorldlineBoxMobile/releases/latest). The two apps ship independently. Check each repository for its downloads and release notes.

1. Keep WorldlineBox running on the PC. Allow connections under **Settings → Device connections**.
2. On the same local network, select the PC on your phone, compare the pairing codes and approve the request on the desktop. You can also scan the QR code shown on the PC. For remote pairing, wait until the desktop shows that remote access is ready.
3. Open an existing conversation on the phone to chat, exchange files or follow a task. Companion memory and DSH tasks stay on the PC. You can pause or revoke access under **Paired devices**.

<details>
<summary>Remote access, notifications and privacy</summary>

The phone prefers a local connection. Remote use requires an online PC with remote access enabled. Keep pairing codes private. If the phone can no longer reconnect, use the connection repair option in the phone's settings to scan a fresh QR code.

Temporary remote access uses [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/concepts/) to relay SSH-encrypted traffic. The desktop publishes encrypted address records for authorized devices via [Pkarr](https://github.com/pubky/pkarr). These records exclude chats, attachments and pairing credentials. Providers may see IP addresses, timestamps and random identifiers. Turning off remote access stops updates, though encrypted records may remain cached.

For notifications, enable **Message alerts** for the connected phone under **Paired devices** and allow Android notifications. If you share your camera during a call, questions and relevant frames may go to the selected vision model. Turning off the camera, leaving the app or ending the call stops sharing.

</details>

## How companions remember and grow

| Where to look | What you'll find |
| --- | --- |
| **Memory → Experiences** | A timeline of direct chats, conversations between companions, group chats, schedule runs and desktop activity. Chat activity appears even when desktop companion mode is off. |
| **Memory → Journal** | A companion can write during chat or turn meaningful experiences into notes while idle. After midnight, it can revisit that day's entries and notes by conversation and write a daily review if it finds new connections. Search by conversation, tag or keyword. |
| **Memory → Organization & dreams** | Dreams draw connections between existing journal entries. Read the narrative, check its sources and review proposed changes. |
| **Character card → Growth and relationships** | Inspect changes in judgment, speaking habits and relationships. Your contact groups and each companion's view of a relationship are stored separately. |

The timeline shows pending work and the earliest time it may be checked. Processing pauses while the app is closed and checks for unfinished work when it reopens. Days without new experiences can stay blank.

**Personal reflection is off by default.** Enable it under **Character card → Schedule**. When idle, a companion can revisit recent experiences if there is enough new material. It may decide to keep its current view. VCP retrieves memories relevant to the conversation, while the character card carries the initial persona and changes supported by evidence.

- **Chat and collaboration.** Open direct and group chats in **Messages**. Manage contacts and groups in **Directory**. The bell beside the plus button takes you to questions, permission requests and memory suggestions awaiting review.
- **Desktop presence.** Open **Floating avatar** from a direct chat. Click the compact avatar to reveal the input, switch to a desktop pet or configure companion mode. Start a video call separately using the phone button.
- **Screen capture.** Starting companion mode enables capture. If it is running when you quit, it resumes on the next launch. Pause or stop it first to keep only the desktop window.

See the [companion guide](docs/user-guide/companions.en.md) for memory sources, retractions, voice input, interrupted tasks and model usage.

## DSH instances and workspaces

Manage multiple [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) runtimes and instances in the launcher. Companions share the selected instance while keeping their own workspaces and topic sessions. Inspect tasks in the web workbench and manage plugins, skills and terminals in the launcher.

- Browse official releases in the launcher's runtime list. Check the launcher for the installed version or the [runtime manifest](resources/dsh-runtime-release.json) for the version bundled by this source tree.
- Share plugins, skills and configuration through `.dshpack` files. To preserve sessions and workspaces, create a snapshot or a full backup. Backups can contain private data.
- The Windows package provides Node.js, Python, Git and FFmpeg for use in DSH. See the [launcher guide](docs/user-guide/dsh-launcher.md) and [portable tools guide](docs/developer/portable-tools.md) in Chinese.

## Digital asset management

![Library navigation, asset canvas and details panel in WorldlineBox](docs/assets/ui/WorldlineBox-Preview.png)

- **Collect and organize.** Import local files or save material from the [built-in browser](docs/user-guide/browser.en.md). Organize assets with folders, tags, ratings and collections. Open separate windows to compare items.
- **Capture.** Start a screenshot or screen recording from the sidebar. Use the [screen tools](docs/user-guide/browser.en.md#screen-tool-startup) to annotate a capture, extract text or save the image directly to your library.
- **Find and preview.** Use [full-text search, filters and similarity search](docs/user-guide/search-and-filters.en.md). Preview images, audio, video, text, PDFs and 3D models. Set custom covers and adjust model materials and textures.
- **Analyze and sync.** Enable [AI descriptions and tags](docs/user-guide/ai.en.md) or [WebDAV sync](docs/user-guide/sync.en.md) as needed. Check the selected files and model settings before using external services.
- **Extend.** Use the [browser extension](docs/user-guide/browser-extension.en.md) for external browsers. [Asset plugins, scripts and MCP](docs/manual/README.md) have their own integrations. Manage DSH plugins in the launcher.

## Data and backups

Libraries live in the folders you choose. Companion chats and memory live in the app's user data directory. DSH manages its own sessions and workspaces. Before switching computers, close the app and back up each location. WebDAV sync covers the asset library only. Withdrawing a memory affects future recall. Original messages and existing backups may still contain it.

## Run from source

Clone the [desktop repository](https://github.com/whoiswennie/WorldlineBox) with Git LFS enabled. Run these Windows scripts from the project root. Setup reads [`.nvmrc`](.nvmrc) and prepares a project-local copy of Node.js, leaving your system installation intact.

| Script | Purpose |
| --- | --- |
| `01-Setup-Environment.bat` | Download and verify tools, dependencies, native modules and model resources. Run it again when the dependency or tool locks change. |
| `02-Start-Development.bat` | Check the environment and start the development app. It shares `%APPDATA%\WorldlineBox` with the installed app by default. Set `WORLDLINEBOX_USER_DATA_PATH` to a separate absolute path for testing. |
| `03-Build-Installer.bat` | Type-check, package and verify the app, then build `out/make/inno/WorldlineBoxSetup.exe` and its checksum file. |

To clean up previous builds, preview the contents of this project's `out` directory with `npm run clean:out -- --dry-run`. Wait for active builds to finish and back up any installers you want to keep before running `npm run clean:out`.

Run `npm run typecheck`, `npm run lint` and `npm run test:bot:quick` for development checks. The live test `npm run test:bot:real` uses your configured model service and may incur charges.

[Developer guide](docs/developer/README.en.md) · [Build and packaging](docs/developer/build-packaging.en.md) · [Troubleshooting](docs/user-guide/troubleshooting.en.md)

## License and credits

Original WorldlineBox code is available under the [MIT license](LICENSE). Thanks to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) for the execution environment, [VCPToolBox](https://github.com/lioensky/VCPToolBox) and [VCPChat](https://github.com/lioensky/VCPChat) for memory and context components, and dolag233 and the [Serpent](https://github.com/dolag233/Serpent) contributors for the asset management foundation.

The Windows package includes authorized Live2D models for DeepSeek-chan and Yachiyo Tsukimi. See the [third-party notices](THIRD_PARTY_NOTICES.md) for component licenses and asset credits.
