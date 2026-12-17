# Vocaroo

A private voice recorder and persistent audio library for a Tailscale network. Independent application using [Vocaroo's simple-audio-recorder](https://github.com/vocaroo/simple-audio-recorder). This is not the source of vocaroo.com.

## Open the recorder

Connect to Tailscale with MagicDNS enabled and enter **http://vocaroo/** including the scheme. The short name redirects to the full HTTPS name for microphone permission. The HTTPS address will be visible after navigation. Short sharing links and QR codes use the same redirect. HTTPS-only clients that block the initial HTTP request need the full HTTPS address or a bookmark. Single-word names may be treated as search terms. The shortcut is for members of the same tailnet using its DNS search domain.

Libraries belong to Tailscale logins. All people and devices using one account can see, edit, share and permanently delete that account's recordings. Tagged clients without a user identity are refused. A share link grants listening and MP3 download to other identified users with network access until revoked. Archives keep their links. Do not expose the app ports, trust arbitrary identity headers, or enable Funnel.

Recordings begin saving during capture. Stop to finalize, preview and rename. An unfinished item can be recovered on the recording device. Only recover once capture has stopped. Acknowledged chunks are on the server. Pending chunks use IndexedDB and may be lost if browser storage is cleared, exhausted or evicted. The most recent encoder buffer can be lost on abrupt termination. Keep the device awake and the recording tab active. Resume uploads by choosing the same original file.

There is no duration, per-file size, overall quota or retention limit in the app. Uploads use 4 MiB chunks with SHA-256 checksums and acknowledged offsets. Disk, browser, network and codec limits apply. Originals stay on disk. FFmpeg produces an MP3 for other formats, so leave room for both. Delete requires confirmation and removes the active files immediately. Backup copies are independent.

## Deployment

Use Docker Compose, MagicDNS and Tailscale HTTPS. The host must stay online with Docker running. This stack uses its own userspace node, without host ports. Its two loopback listeners trust Tailscale Serve only. Do not share this network namespace with untrusted containers.

1. Copy `.env.example` to `.env` and set CANONICAL_HOST to vocaroo followed by your tailnet DNS suffix. Ensure this machine name is free. If overriding VOCAROO_DATA, adjust all paths below.
2. Create the storage directories and register the sidecar once. Follow the printed sign-in URL privately. Confirm the assigned hostname matches the configuration.
3. Start the stack and check the redirect from a second device.

```sh
mkdir -p -m 700 "$HOME/vocaroo-data/app" "$HOME/vocaroo-data/tailscale"
docker compose run --rm --no-deps --entrypoint sh tailscale -c 'tailscaled --tun=userspace-networking --statedir=/var/lib/tailscale >/dev/null 2>&1 & sleep 1; tailscale up --hostname=vocaroo --accept-dns=false && sleep 2'
docker compose up -d --build
docker compose exec tailscale tailscale serve status
curl -IL http://vocaroo/
```

Allow time for certificate issuance. Grant TCP 80 and 443 in your tailnet policy to intended users. Rebuild after updates with `docker compose up -d --build`. Persistent audio and SQLite files live under ~/vocaroo-data/app. Keep the sibling tailscale state private. Monitor node key expiry in Tailscale.

## Backup and recovery

Use Node 24 or newer on the host. Schedule during downtime. Stop capture and uploads first. Choose a fresh destination on a mounted, protected backup drive. The script checks SQLite integrity, validates original hashes and verifies copied files. A failed copy leaves a .partial directory. No automatic deletion or scheduled backup is configured.

```sh
export BACKUP=/Volumes/Backup/vocaroo-$(date +%Y%m%d-%H%M%S)
docker compose stop app
node scripts/library.ts backup "$HOME/vocaroo-data/app" "$BACKUP"
docker compose up -d app
node scripts/library.ts verify "$BACKUP"
```

Restore to a fresh directory with `node scripts/library.ts restore "$BACKUP" "$HOME/vocaroo-data/restored"`. Verify that directory. With the app stopped, move the existing app directory to a safe unused location and move restored into its place, then recreate the app. The library backup excludes Tailscale credentials. On another host, enroll a fresh sidecar. Protect backups as private audio and share tokens.

## Development and checks

With Node 24+, npm, FFmpeg and FFprobe installed:

```sh
npm ci
npm run build
npm test
npx playwright install chromium --only-shell
npm run test:ui
# Optional synthetic 2 GiB WAV transfer and conversion. Allow 3 GiB free.
node tests/large.mjs
```

The tests use temporary storage and local, synthetic identity headers. The UI tests use Chromium's simulated microphone. Production authentication requires the isolated Serve proxy. The UI currently uses plain CSS, React and WaveSurfer. SQLite holds metadata, permissions and processing state. The processing queue restarts automatically. Audio is served with byte-range support.

## Third-party software

The recording library declares MIT in its [package metadata](https://github.com/vocaroo/simple-audio-recorder/blob/master/package.json). The upstream [licensing notes](https://github.com/vocaroo/simple-audio-recorder#licenses) flag the separate [lamejs](https://github.com/zhuker/lamejs) encoder licensing. The build copies the unmodified MP3 worker from the pinned npm dependency. FFmpeg comes from Debian. Review upstream terms before redistribution.
