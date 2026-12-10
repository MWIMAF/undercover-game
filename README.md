# 🕵️ Undercover

An online party word game for 3–20 players, played in the browser on phones and computers.

Everyone gets a secret word, but the Undercover's word is slightly different. Take turns giving clues, then vote out whoever seems suspicious. Can the Civilians catch the impostors before it's too late?

- **Languages:** Bahasa Indonesia (default), English, Español
- **Roles:** Civilians, Undercover (1–5), and an optional Mr. White, who gets no word at all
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

## Play online with friends (free, no account, no card)

A [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/) gives the game on your computer a public link that anyone can open.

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
- Keep your computer from going to sleep during the game.
- If you changed the port (for example `PORT=3001 npm start`), use that port in the tunnel command too.
- Quick tunnels are meant for testing and casual play. For a link that's always online, host the game on a server instead.

## Cara main online (Bahasa Indonesia)

1. Install [Node.js](https://nodejs.org), lalu jalankan `npm install` dan `npm start`.
2. Install cloudflared (Windows: `winget install Cloudflare.cloudflared`).
3. Di terminal kedua, jalankan `cloudflared tunnel --url http://localhost:3000`.
4. Bagikan link `https://….trycloudflare.com` ke teman-temanmu.

Game hanya bisa dimainkan selama komputermu menyala dan kedua terminal tetap terbuka. Link-nya berganti setiap kali tunnel dijalankan ulang.

## Project files

| File | What it does |
|---|---|
| `server.js` | Game server: rooms, roles, turns, timers, votes and scores |
| `words.js` | Word pairs for each language — add your own |
| `public/index.html` | The page players open |
| `public/app.js` | Draws each screen and sends player actions |
| `public/i18n.js` | All on-screen text; copy a language block to add a new language |
| `public/style.css` | Look and layout for phone and desktop |
