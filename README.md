# Kernel

Electron client for Discord by Kernel Productions, with a Discord-style screen share picker (Applications / Screens tabs, live thumbnails, system audio toggle).

```
npm install
npm start        # run
npm run dist     # build Windows installer
```

## Updates via GitHub
Put this project in a GitHub repo, then in the app: Settings > Kernelord > "Atualizações" and set `owner/repo`.
On every launch Kernel downloads `renderer.js` and the plugins listed in `plugins/index.json` from the repo (no rebuild needed).
For full app updates, publish a GitHub Release containing `Kernel-Setup-x.y.z.exe` and `latest.yml` (from `dist/`).
