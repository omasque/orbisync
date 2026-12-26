<img src="docs/logo.svg" width="112" alt="">

# Orbisync

Keeps your Obsidian vault the same on all your devices, on phone and desktop. One code, no account, and your notes are never stored on anyone else's computer.

Help and manual: [robhackney.com/software/orbisync](https://robhackney.com/software/orbisync/)

## Set up

1. On your first device, open **Settings → Orbisync** and press **Make a code**. The code is copied.
2. On each other device, install Orbisync and paste the code under **Another device**.

Devices sync while Obsidian is open on at least two of them. If one closes, the others carry on, and unfinished transfers resume when it comes back. Leaving Obsidian open on one computer makes it a meeting point for the rest.

**Treat the code like a password.** Anyone who has it can read and change the vault.

Don't also sync the same vault with iCloud, Dropbox or Obsidian Sync. Keep a separate backup, as you should with any sync tool.

## Looking after your notes

- Every file written is read back and checked.
- When two devices change different parts of the same note, both changes are merged. When they change the same part, both versions are kept.
- Replaced and deleted text is kept as old versions, which you can bring back.
- On a computer, the logo in the bottom corner shows what is happening: apart while it waits for your other devices, turning while files move, whole when everything matches.
- A daily check finds damaged files and repairs them from another device.

## Network use

Orbisync needs the internet to introduce your devices to each other. It uses:

- **Public Nostr relays**, run by volunteers, to pass the first "I'm here" messages between your devices. These messages are encrypted with your code. The relays don't receive your notes.
- **Public STUN servers** run by Google (`stun.l.google.com`) and Cloudflare (`stun.cloudflare.com`), so each device can learn its own internet address.

After that, notes travel directly between your devices over an encrypted WebRTC connection. Relays and STUN servers can see your IP address, as any internet service can. Some strict work or mobile networks block direct connections, and devices on them may not be able to sync.

There is no telemetry, no account, no payment and no advertising. Orbisync only touches files inside your vault, and keeps its own records in Obsidian's app storage on each device.

## Build

```
npm install
npm test
npm run build
```

The release `main.js` is minified from the source in this repository. GitHub builds each release itself and signs it. To check a copy: `gh attestation verify main.js --repo omasque/orbisync`.

## Credits

Built on [Trystero](https://github.com/dmotz/trystero) (MIT) for connections and [node-diff3](https://github.com/bhousel/node-diff3) (MIT) for merging. Written by Rob Hackney with Claude, Anthropic's AI, which wrote most of the code.

## Support

This is a personal project, looked after in spare time. It is kept working with Obsidian, and if that ever stops it will be handed on or taken out of the plugin list. New features aren't promised, so fork it and make it yours. It is free, and it comes with no warranty.

## Licence

[0BSD](LICENSE). Use it, change it, sell it, build on it. You don't need to ask or give credit. The libraries inside it keep their own MIT licences, copied in [THIRD-PARTY.md](THIRD-PARTY.md).
