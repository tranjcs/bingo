# Event Bingo

Photo bingo for parties, weddings and conferences. The host writes the list of events, and every guest gets their own shuffled card. Guests mark a square by taking or uploading a photo of that moment.

## How it works

**Host**
1. Open the home page and fill in **Host a game**: event name, card size (5×5, 4×4 or 3×3), free centre square, how many prizes per category, and the events (one per line).
   - If you add more events than there are squares, each guest gets a different random mix.
2. You land on the host dashboard. It shows the **room code**, the **guest link**, a **QR code** and a Share button.
3. During the game you can see every player's card, open any photo and **reject** it (that square is unmarked and their placings are re-checked), remove a player, and **end the game** to freeze uploads.
   - The host key is saved in your browser. Use "Copy my host link" to open the dashboard on another device, and keep that link private.

**Guests**
1. Open the link, scan the QR code, or enter the code on the home page, then type a name.
2. Tap a square, then **Take a photo** or **Upload from library**. Photos are shrunk on the phone before upload.
3. Tap a marked square to view, retake or remove its photo. The **Photos** tab shows everyone's pictures.

**Winners** are ranked by finishing order in four categories:

| Category | Needs |
|---|---|
| 🎯 Bingo | 1 complete line (row, column or diagonal) |
| ✌️ Double Bingo | 2 lines |
| 🔥 Triple Bingo | 3 lines |
| 🏆 Blackout | every square |

Everyone sees live announcements ("Jamie got Double Bingo — 2nd!"). The winner gets confetti and is told whether they placed in the top *N* prize spots.

## Running it

```bash
npm install
npm start          # http://localhost:3000
npm test
```

Environment variables: `PORT` (default 3000) and `DATA_DIR` (default `./data`, where the JSON database and the uploaded photos are stored).

To let guests' phones reach it, deploy it to any Node host that has a persistent disk (Render, Fly.io, Railway, a VPS), or run it on a laptop on the venue Wi-Fi and share `http://<laptop-ip>:3000`. Phone cameras need HTTPS to be opened from a web page on some browsers. Uploading from the library works either way.

## Tech

Node + Express, `multer` for uploads, `qrcode` for the QR code, and Server-Sent Events for live updates. Plain HTML/CSS/JS frontend, with no build step.
