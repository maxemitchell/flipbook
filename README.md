# Flipbook

Turn a video into a music video with Krea 3. Every frame is edited with K3 Fast, and words in the prompt change with the beat, the kick drum or the volume of a song you pick.

Powered by the [Krea API](https://www.krea.ai/docs/developers/introduction).

## Run it

You need [Bun](https://bun.sh) and a Krea API token.

```sh
cp .env.example .env   # then paste your token into .env
bun server.ts
```

Open http://127.0.0.1:4173.

## Where your token lives

The token stays in `.env` on your machine. The browser never sees it: the small server in `server.ts` adds it to requests and forwards only the two calls the app makes, creating a Krea 3 edit and checking a job. The server listens on 127.0.0.1 only, so other devices on your network can't use it. Set `HOST` or `PORT` to change that.

Your videos, songs, settings and rendered frames are stored in your browser and are never uploaded, except the frames sent to Krea 3 for editing.

## Cost

Each frame is one K3 Fast edit at 1K, about $0.05. The header shows the frame count and price before you render. An 8-second clip at 12 fps is 96 frames, about $4.80.
