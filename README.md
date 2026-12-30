# HomeThread

**Your notes as chats – on iPhone and Mac, synced through your own server. Messenger look and feel, but nothing is ever sent to anyone.**

HomeThread looks and works like a classic secure messenger: a chat list with avatars and badges, bubbles, voice notes, photos, polls, reactions, pinned and starred entries, groups with a picture and an info page. But every "chat" is a note room just for you. Write a shopping list into *Groceries*, collect links in *Ideas*, plan a trip in a *Trip to Lisbon* group – and find it again on your Mac a second later.

Everything is stored on the device first (offline-first) and synced with a small server you run yourself (Docker, about 60 MB RAM). Groups are designed so that later more people on the same server can join a room.

> **Status:** first release. UI in **English and German** (follows the system language). Code comments are in German.
>
> Built with help from [Claude Code](https://claude.com/claude-code). Inspired by the design of open-source messengers – no code, translations or icons were copied; all layouts, texts and the icon are our own.
>
> **Personal project:** no guarantees, no support promises. Bug reports and pull requests are welcome, but I answer when I have time.
>
> Part of the HomeRoll family – see also [HomeRoll](https://github.com/silentprovider423/HomeRoll) (photos on your own Immich server).

<p align="center">
  <img src="docs/screenshots/ios-1-chats.png" width="190" alt="Chat list">
  <img src="docs/screenshots/ios-2-chat.png" width="190" alt="Group with checklist, reply, location">
  <img src="docs/screenshots/ios-3-checklist.png" width="190" alt="Checklist">
  <img src="docs/screenshots/ios-4-dark.png" width="190" alt="Dark mode with photo">
</p>
<p align="center">
  <img src="docs/screenshots/mac-1-light.png" width="780" alt="Mac app with two columns">
</p>
<p align="center"><sub>Screenshots with invented demo content in a demo account.</sub></p>

## Features

**Chats and groups (note rooms)**
- Chat list with avatar, last entry, time, pinned rooms on top, **"new from another device"** badge, drafts
- Swipe to pin, mark as seen/new, archive, delete; context menu; archive section
- **New chat** (name + picture) and **new group** (choose people → name + picture → create)
- Group info: picture, rename, description, people list (add/remove people of your server), media & files, starred, polls, checklists, places, convert chat ⇄ group, save chat as text file, delete all entries, delete group

**Entries**
- Text with links and **bold**/_italic_, edit your own text – **earlier versions are kept** (last 20, shown in the entry's details)
- **Voice notes** with waveform (record, discard, add; playback with progress)
- **Photos and videos** (camera on iPhone, photo library, up to 10 at once) – photos are resized to 2560 px and stored **without EXIF/location data**
- **Preview before adding**: swipe through the chosen photos/videos, add a **caption** to each, remove single ones
- **Recent photos** right in the attach sheet (iPhone): tap a few, *Continue*, done
- **Link previews**: a card with title, picture and site under entries with a web link (fetched on the device, cached; can be turned off in Settings)
- **Share from other apps** (iPhone/iPad): *HomeThread* in the share sheet of Safari, Maps, Photos, Files … – choose a chat, add a comment; it is added the next time you open HomeThread
- **Files** of any type (Quick Look preview); folders are packed as ZIP. Large files upload in parts with progress, continue where they stopped after an interruption (up to 2 GB), and never hold up your texts
- **Location** (current location or a pin on the map, with a name; static map preview, opens in Maps)
- **Polls** (single or multiple choice, live results or hidden until closed, end poll, winner marked)
- **Checklists** (tick off, add items inline, hide done items)
- **Mac: select text across several entries** – click and drag over as many bubbles as you like (the list scrolls along at the top and bottom edge), double-click selects a word, triple-click a whole entry, ⌘C or right-click › *Copy Selection* copies, Esc clears
- **Mac: freeze log** – if the window ever stops responding for more than half a second, the app notes when and for how long in `~/Library/Logs/HomeThread/` (from 2 s with a stack sample; no entries or titles, nothing leaves the Mac)
- **Entry menu**: long-press an entry on iPhone (reaction bar on top, actions below); on the Mac hover an entry and click the arrow next to it, or right-click
- **Reply/quote** (menu or swipe right on iPhone), tap the quote to jump to the original
- **Reactions** (👍 👎 ❤️ 😂 😢 🙏 + more, or **all emoji with search** – English names and common German words, recently used on top), **star** entries, **pin** entries to the top bar of a room
- **Double-tap** an entry on iPhone for a quick reaction (choose the emoji or turn it off in Settings)
- **Select several entries** (menu → *Select…*) to copy, forward or delete them at once
- **Link to an entry** (`homethread://entry/…`): copy it from the menu and paste it into another note – tapping it jumps to that entry
- **Read aloud** (on the device, language detected from the text)
- **Photos**: swipe left/right through all photos and videos of a chat, pinch to zoom and drag around, double-tap zooms at the spot, swipe down to close (iPhone); arrow keys on the Mac
- **Voice notes** at 1×, 1.5× or 2× (tap the speed while playing)
- Messages with only 1–3 emoji are shown **large**, without a bubble
- **@mentions** in groups (suggestions while typing, highlighted in the chat)
- **Reminders** for an entry (local notification on this device; tapping it opens the entry)
- **Scan documents** to PDF (iPhone), **paste** images and files with ⌘V and **drag** them into a chat (Mac)
- **Wallpaper** per chat (on this device), **app lock** with Face ID / Touch ID / passcode
- Optional **Spotlight** search for your entries, **Shortcuts/Siri**: “Add note” and “Open chat”
- **Forward** an entry as a copy into another chat (attachments are copied too), **details** (kind, author, device, created/edited, sync state, file size, dimensions …; on iPhone also swipe left)
- Copy, share, **save** photos and videos to Photos (iPhone) or *Save As…* (Mac), delete on all devices, retry failed uploads

**Search**
- Search all chats (full text, case and accent insensitive, prefix search) with scopes: text, media, places, polls, checklists, starred
- Search inside a chat with up/down navigation

**Sync**
- Local SQLite database: the app works fully offline; every change is applied locally first and queued
- The queue is replayed when the server is reachable (idempotent operations, so retries never duplicate anything); attachments upload/download in the background
- **Instant sync** while the app is in the foreground: the app keeps one waiting request open (`/api/sync?…&wait=25`), the server answers as soon as another device changes something – entries show up within about a second. Also on open, pull to refresh and every 15 s as a fallback (older servers without `wait` keep working with the 15 s rhythm); change log on the server (`/api/sync?since=…`), deletions arrive as tombstones
- Conflicts: entries are append-only; edits, reactions, votes, checklist ticks and room settings are last-writer-wins per field

**Account and security**
- Sign in with server address, username, password and **authenticator code (TOTP)** → the device receives its own long-lived token, stored in the Keychain
- **Devices** list in Settings: rename, sign out single devices (e.g. a lost phone)
- Change password; reset password with the authenticator code (signs out all devices)

**Mac**
- Desktop-messenger window: a slim bar on the left (Chats, Starred, Archive, Settings, profile), the chat list with search next to it, the chat on the right, room info as a third column (⌘I)
- ⌘N new chat, ⇧⌘N new group, ⌘F search in chat, ⇧⌘F search all chats, ⌘R sync, Return adds an entry (configurable), Settings (⌘,)

**Look**: classic secure-messenger style – on iPhone a solid tab bar, light green own bubbles, date pills and a plain input bar with +, camera and microphone; on the Mac a dark-grey desktop layout with tinted initials avatars, full timestamps in the bubbles and a "New message…" compose bar. Light and dark mode.

**Import**: bring your Threema history (iPhone, via an iMazing app extraction) into your account – groups, texts, photos, files, voice notes, polls, quotes and stars with their original dates. See [docs/SETUP.md](docs/SETUP.md#8-import-from-threema-imazing-app-extraction).

## Requirements

- The HomeThread server (folder [`server/`](server), Docker Compose) – see **[docs/SETUP.md](docs/SETUP.md)**
- iPhone with iOS 26 · Mac with macOS 15 or newer
- To build: Xcode 26, [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`)

## Web app (Windows, Linux, any browser)

The server also serves a full web version under `/app/` (for example `https://thread.example.com/app/`) – same account, same data, same instant sync as on iPhone and Mac. Sign in with username, password and authenticator code; the browser keeps the session as its own device (sign it out under Settings › Devices). Everything is stored in the browser first (IndexedDB), works offline and syncs when the connection is back. On phones and tablets it switches to a touch layout (one column, bottom bar, long press for the menu, swipe right to reply) and can be added to the home screen.

It covers chats and groups, text with links and formatting, photos and videos (preview with captions, viewer with zoom), files, voice notes (record and play), locations, polls, checklists, replies, reactions, stars, pins, editing with history, forwarding, multi-select, entry links, details, read aloud, reminders, search, room info with members, archive, wallpaper, export, devices and password change. In Edge or Chrome you can install it as its own window ("Install this site as an app").

Plain HTML/CSS/JavaScript without a build step or third-party code (`web/`), served by the same Caddy with a strict Content-Security-Policy. Development: `python3 tools/web-dev.py --server https://your-server` serves `web/` and forwards `/api` and `/auth`.

## Install without a Mac

1. Set up your server ([docs/SETUP.md](docs/SETUP.md)) and create your account with the admin command (you get a password and a QR code for your authenticator app).
2. Download `HomeThread-<version>.ipa` from the latest release and install it with [SideStore](https://sidestore.io) or [AltStore](https://altstore.io). A free Apple ID is enough, the app then has to be refreshed every 7 days. The share extension uses one extra app ID of the free account's weekly limit.
3. Open the app, enter your server address, username, password and the current code from your authenticator app.

## Build & install

```bash
git clone https://github.com/<you>/homethread.git
cd homethread
xcodegen generate
open HomeThread.xcodeproj
```

1. Set your own **bundle identifiers** in `project.yml` (defaults `org.homeroll.thread`, `org.homeroll.thread.mac`) and select your team in Xcode.
2. Scheme **HomeThread** → run on your iPhone; scheme **HomeThreadMac** → run on your Mac.
3. Unsigned IPA for sideloading: `./build-ipa.sh`. Mac app (ad-hoc signed, in `build-mac/`): `./build-mac.sh`.

### Simulator with a test account

Never use your real account for tests. Create a test user on your server (`add-user … --hidden`) and put its data into a git-ignored file:

```bash
cat > .test-account <<'X'
THREAD_SERVER=http://192.0.2.10
THREAD_PUBLIC_SERVER=https://thread.example.org
THREAD_USER=thread-test
THREAD_PASSWORD=<password of the test user>
THREAD_TOTP_SECRET=<authenticator secret of the test user>
X
xcrun simctl create "HomeThread Test" "iPhone 17 Pro Max" > .sim-udid
python3 tools/test-tokens.py      # signs in two test devices once, keeps the tokens in .test-tokens (git-ignored)
./sim-run.sh                      # build, install, start signed in (debug builds only)
./test.sh                         # unit tests, live tests against the server, UI tests
```

Debug builds read `THREAD_SERVER` + `THREAD_TOKEN` (or `THREAD_USER`/`THREAD_PASSWORD`/`THREAD_TOTP_SECRET`) from the launch environment, plus `THREAD_RESET=1`, `THREAD_OPEN=<chat>` and `THREAD_APPEARANCE=1|2`. Release builds ignore all of them.

## Privacy

- The app talks **only** to your HomeThread server (plus Apple Maps for map previews and place search).
- No analytics, no third-party SDKs, no push service.
- Device token in the Keychain (this device only); the local database and files stay in the app's container.
- Photos are re-encoded without metadata before they leave the device.
- The server stores passwords with Argon2id, requires an authenticator code, locks addresses after 3 failed attempts (escalating), has a global lock against distributed guessing, and serves nothing but `/api/` and `/auth/`.

## Project layout

```
Shared/Core/  SQLite store, API client, sync engine (AppModel), media, audio, keychain/TOTP
Shared/UI/    chat list, chat view, bubbles, input bar, composers, room info, search, settings, iPhone/Mac roots
ShareExt/     share extension (iPhone/iPad): hands shared items to the app through the app group
web/          web app (plain JS modules, no build step), served under /app/
iOS/ macOS/   app entry points, Info.plist, asset catalogs
server/       sync server (Python/FastAPI + SQLite) and Caddy, Docker Compose, server tests
Tests/        unit tests, live tests against a test account, UI tests
tools/        icon generator, string catalog builder, demo data, screenshots
```

## License

[GPL-3.0](LICENSE) (GNU General Public License v3.0; releases up to this change were published under MIT).

<!-- home-apps:start -->
## More Home apps

Same idea, other Apple apps – all free, open source and self-hosted:

- **[HomeRoll](https://github.com/silentprovider423/HomeRoll)** – Photos · Immich
- **[HomeRoll Desktop](https://github.com/silentprovider423/HomeRoll-Desk)** – Photos for Mac · Immich
- **[HomeRoll TV](https://github.com/silentprovider423/HomeRoll-TV)** – Photos for Apple TV · Immich
- **[HomeTune](https://github.com/silentprovider423/HomeTune)** – Music · Navidrome
- **[HomeNotes](https://github.com/silentprovider423/HomeNotes)** – Notes · Nextcloud
- **[HomePost](https://github.com/silentprovider423/HomePost)** – Mail · IMAP/SMTP or JMAP
- **[HomeFind](https://github.com/silentprovider423/HomeFind)** – Find My · Dawarich
- **[HomeCast](https://github.com/silentprovider423/HomeCast)** – Podcasts · PinePods

All apps: [github.com/silentprovider423](https://github.com/silentprovider423)
<!-- home-apps:end -->

---

## Deutsch

**HomeThread** ist eine App für iPhone und Mac im Look eines klassischen Messengers – aber sie verschickt nichts an andere. „Chats“ und „Gruppen“ sind Notiz-Räume nur für dich: Text, Sprachnotizen, Fotos, Dateien, Orte, Abstimmungen und Checklisten, mit Reaktionen, Antworten, Anheften und Merken. Alles liegt zuerst auf dem Gerät und gleicht sich mit deinem eigenen Server ab. Die Oberfläche gibt es auf Deutsch und Englisch. Funktionen, Voraussetzungen und Installation stehen oben, die Server-Einrichtung in [docs/SETUP.md](docs/SETUP.md).
