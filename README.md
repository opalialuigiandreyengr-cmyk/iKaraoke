# Videoke Night 🎤

YouTube karaoke for your TV. The TV plays the songs full screen; everyone's phone is the remote.

- **TV screen** (`/tv`): plays songs with YouTube's official player, shows a QR code and room code, counts down to the next singer, shows a score after each song, and lists the top singers of the night.
- **Phone remote** (`/r/ROOMCODE`): search and reserve songs with your name, play/pause, next, stop, restart, back or forward 10 seconds, a volume slider and mute, a progress bar, and the song line (sing next, move up/down, remove).
- **Mic score:** turn on Mic score on the singer's phone and hold it like a mic. It listens for a steady singing voice louder than the room and scores 60 to 100. Without it, the score is just for fun.
- **Reactions:** tap 👏 🎉 ❤️ 🔥 😂 🎤 on a phone and they float up on the TV's bottom bar.
- **Tonight tab:** every song sung tonight with its score, and one tap to reserve it again.
- **No accounts or keys needed.** Phones talk directly to the TV with WebRTC (PeerJS's free public server just introduces them). The song list is saved in the TV browser's local storage, so it survives a refresh.
- **Songs:** search by song or artist right on the phone, with no key. Search goes through free public YouTube mirrors (Invidious and Piped). If they're all busy, paste a YouTube link instead.

Ads: this uses YouTube's official embedded player and doesn't block or skip ads. Sign in to YouTube Premium in the TV's browser to play without ads.

---

## Put it online (Vercel)

Your GitHub repo is already connected to Vercel, so pushing the code is all it takes.

1. Copy everything in this folder into your repo (`iKaraoke`), next to its `.git` folder. If the repo already has files from a starter template (like `app/`, `package.json`), replace them with these. Don't copy `node_modules` or `.next`.
2. Commit and push:
   ```bash
   git add .
   git commit -m "Add Videoke Night karaoke app"
   git push
   ```
3. Vercel builds it by itself. In Vercel, check the project's **Framework Preset** is **Next.js** (Settings > Build and Deployment). No environment variables are needed.
4. When the deployment shows **Ready**, note your address, for example `https://ikaraoke.vercel.app`.

## Use it

1. On the TV, open the TV browser and go to `https://YOUR-ADDRESS/tv`.
2. Press **OK** on the TV remote to start. (TVs need one button press before they're allowed to play sound.)
3. Everyone scans the QR code on the TV, types their name, searches for a song and taps **Reserve**.
   - "karaoke" is added to every search. Pasting a YouTube link works too.
4. The first song starts by itself. After each song the next singer is called up with a countdown.

**TV remote keys:** OK = play/pause, → = next song, ← = restart song, ↑/↓ = volume, F = full screen (keyboard).

**Room code:** the TV keeps the same room code. Use **New room code** on the start screen if you want a new one. Only one screen can host a room at a time.

## Optional: official YouTube search

The free mirrors can be slow or down at times. If you'd rather use YouTube's official search:

1. Go to https://console.cloud.google.com, create a project, open **APIs & Services > Library**, and enable **YouTube Data API v3**.
2. Open **Credentials > Create credentials > API key**. Restrict it to the YouTube Data API v3.
3. In Vercel, open your project's **Settings > Environment Variables**, add `YOUTUBE_API_KEY` with the key (and optionally `YOUTUBE_REGION` = `PH`), then redeploy.

The free quota covers about 100 searches a day; repeat searches are cached.

## Run it on your own computer

```bash
npm install
npm run dev
```

Open `http://localhost:3000/tv`. Phones on the same wifi can open `http://YOUR-COMPUTER-IP:3000/r/ROOMCODE`.

## Good to know

- **TV browsers:** the TV browser has to support YouTube embeds and WebRTC. Recent Samsung (Tizen), LG (webOS) and Android/Google TV browsers usually do. If yours struggles, open the TV page on a laptop and connect it to the TV with HDMI, or cast a Chrome tab.
- **Some videos won't play** because their owner blocks embedding. The TV skips them and tells you why.
- **If phones can't connect,** the TV shows a red dot. It keeps retrying by itself. Refreshing the TV page also works; the song list is kept.
- **The score is for fun.** It isn't measuring your singing.

## How it's built

- Next.js (App Router), deployed on Vercel.
- `app/tv/page.tsx`: the TV. Holds the song list, runs the YouTube IFrame Player API, and accepts phone connections with PeerJS.
- `app/r/[code]/page.tsx`: the phone remote. Connects to the TV's PeerJS id and sends commands.
- `app/api/video`: looks up a pasted link's title with YouTube's public oEmbed (no key).
- `app/api/search` and `lib/keylessSearch.ts`: song search through public Invidious/Piped mirrors, several tried at once; uses the YouTube Data API instead if `YOUTUBE_API_KEY` is set. If the server can't reach a mirror, the phone tries them directly.
