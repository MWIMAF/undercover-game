# 🕵️ Undercover

An online party word game for 3–20 players, played in the browser on phones and computers.

Everyone gets a secret word, but the Undercover's word is slightly different. Take turns giving clues, then vote out whoever seems suspicious. Can the Civilians catch the impostors before it's too late?

- **Languages:** Bahasa Indonesia (default), English, Español
- **Roles:** Civilians, Undercover (1–5), and an optional Mr. White, who gets no word at all
- **Words:** 580+ word pairs; the host picks Normal, Funny or Mix, and can reroll the words mid-game without changing anyone's role
- **Extras:** clue and vote timers, avatars, emoji reactions, points, win streaks and a Detective badge

## How to play

1. One player creates a room and shares the 4-letter code or the link.
2. Each player taps to see their secret word. Civilians share a word, and the Undercover has a similar one but doesn't know they're the Undercover.
3. Players take turns giving one clue about their word, without saying it.
4. When everyone has spoken, players vote, and whoever gets the most votes is out.
5. If Mr. White is voted out, they get one guess at the Civilians' word, and a correct guess wins the game.
6. Civilians win when every impostor is out. The impostors win if they last until only one Civilian is left.

## Run it on your computer

You need [Node.js](https://nodejs.org) 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. To test alone, open several browser tabs; each tab counts as a different player.

## Quick start: one-click launcher

**Windows:** double-click **`Start Undercover.bat`**.

**Any system:** run `npm run online` in the project folder.

The launcher:

1. installs the game files the first time
2. starts the game on this computer
3. opens a free Cloudflare link for friends (it offers to install `cloudflared` with winget if it's missing)
4. waits until that link really works, copies it to your clipboard and opens it in your browser

You'll see a window like this:

```
========================================================
  UNDERCOVER IS RUNNING
========================================================
  Share this link with your friends:
    https://some-random-words.trycloudflare.com  (copied)

  On this computer:  http://localhost:3000
  Same Wi-Fi:         http://192.168.1.20:3000
--------------------------------------------------------
  Keep this window open while you play.
  Close it or press Ctrl+C to stop the game.
========================================================
```

- Keep the window open while you play; closing it stops the game.
- If the online link drops, the launcher makes a new one and shows it.
- If Cloudflare says it's not giving out new links right now, you've started many links in a short time. The launcher waits and tries again; the Wi-Fi link works meanwhile.
- `npm run local` (or `Start Undercover.bat --local`) skips Cloudflare, for players on the same Wi-Fi only.

## Play online with friends, step by step (free, no account, no card)

If you'd rather run each part yourself, a [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) gives the game on your computer a public link that anyone can open.

### 1. Install cloudflared (once)

**Windows**

```powershell
winget install Cloudflare.cloudflared
```

Close and reopen the terminal afterwards so the command is found.

**macOS**

```bash
brew install cloudflared
```

**Linux:** download it from the [cloudflared releases page](https://github.com/cloudflare/cloudflared/releases).

### 2. Start the game

In the project folder:

```bash
npm start
```

### 3. Open the tunnel

In a **second** terminal:

```bash
cloudflared tunnel --url http://localhost:3000
```

After a few seconds it prints a link like this:

```
https://some-random-words.trycloudflare.com
```

Send that link to your friends. Everyone, including you, should play through that link.

### Good to know

- The game only works while your computer is on and **both** terminals are running. Closing either one ends the game for everyone.
- You get a **new link every time** you start the tunnel, so share the new one.
- Wait about 10 seconds before opening a new link. Opening it too early can make your network remember it as "site not found" for a few minutes. (The launcher handles this for you.)
- Keep your computer from going to sleep during the game.
- If you changed the port (for example `PORT=3001 npm start`), use that port in the tunnel command too.
- Quick tunnels are meant for testing and casual play. For a link that's always online, host the game on a server instead.

## Cara main online (Bahasa Indonesia)

**Cara cepat:** install [Node.js](https://nodejs.org), lalu klik dua kali **`Start Undercover.bat`**. Link online otomatis disalin dan dibuka di browser. Bagikan link itu ke teman-temanmu.

**Cara manual:**

1. Install [Node.js](https://nodejs.org), lalu jalankan `npm install` dan `npm start`.
2. Install cloudflared (Windows: `winget install Cloudflare.cloudflared`).
3. Di terminal kedua, jalankan `cloudflared tunnel --url http://localhost:3000`.
4. Bagikan link `https://….trycloudflare.com` ke teman-temanmu.

Game hanya bisa dimainkan selama komputermu menyala dan kedua terminal tetap terbuka. Link-nya berganti setiap kali tunnel dijalankan ulang.

## Project files

| File | What it does |
|---|---|
| `Start Undercover.bat` | Double-click launcher for Windows |
| `launcher.js` | Starts the game and the Cloudflare link together |
| `server.js` | Game server: rooms, roles, turns, timers, votes and scores |
| `words.js` | Word pairs for each language — add your own |
| `public/index.html` | The page players open |
| `public/app.js` | Draws each screen and sends player actions |
| `public/i18n.js` | All on-screen text; copy a language block to add a new language |
| `public/style.css` | Look and layout for phone and desktop |
