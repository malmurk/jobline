# Put Jobline on a server

## For a company

Copy the names from `.env.example`. `APP_ORIGIN` and `APP_SECRET` are required, and `DATABASE_URL` for PostgreSQL. The first start creates the owner from `OWNER_EMAIL` and `OWNER_PASSWORD`.

Set `TRUST_PROXY=1` when the proxy in front adds `X-Forwarded-For`. Without it the application cannot tell addresses apart: guesses at passwords are then limited per account only, and the server says so when it starts. A public demo does not start without it. Never set it without such a proxy, because then anyone can invent an address.

Put a proxy with HTTPS in front of it.

## The public demo

These settings are all needed. The server refuses to start when one of the first four is missing.

| Setting | Value |
|---|---|
| `DEMO_MODE` | `1` |
| `APP_ORIGIN` | The address people open, with `https://` and without a path: `https://demo.example.com` |
| `APP_SECRET` | 32 random characters or more, for example from `openssl rand -hex 32`. Keep it the same between starts |
| `TRUST_PROXY` | `1` |
| `DATA_DIR` | A folder of its own, empty at the first start. The Docker image uses `/data`. The database in it is deleted and made again at every start |
| `DATABASE_URL` | Not set. Together with `DEMO_MODE` the server does not start |
| `DEMO_RESET_HOURS` | Can stay out. Hours after which a copy goes once its visitor pauses, 6 by default |

And around it:

- **One proxy with HTTPS, and no other way in.** It must add the address of the visitor at the end of `X-Forwarded-For`; nginx does that with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. The port of the application must not be reachable from outside, or anybody can invent an address: publish it as `127.0.0.1:4310:4310`. With a CDN in front, let the proxy put the real address of the visitor there, otherwise all visitors behind the CDN count as a few.
- **A limit on requests for each address in the proxy**: 5 a second with a burst of about 20 for everything except `/_next/static/`, and 6 MB for the size of a request. At 20 a second, one address made the board slow for everybody (5 seconds and more); at 5 it stayed near 0.1 s. The burst is not measured.
- **An IPv4 address only, no AAAA record.** Visitors with IPv6 are counted by /64, and one home line can have 256 of those, enough to take every place in the demo.
- **2 GB of memory and 2 GB of disk.** [DEMO.md](DEMO.md) has the measurements. The data of all visitors stops at 800 MB, PostgreSQL's log at about 50 MB.
- **One running server for each `DATA_DIR`.** Stop the old one before the new one starts.
- `/api/health` answers 200 as long as the server works, also when the demo is full. A full demo answers `/` and `/sign-in` with 503, a plain page and `Retry-After`, and has room again when visitors leave.

```
docker build -t jobline .
docker run -d --restart unless-stopped --memory 2g -p 127.0.0.1:4310:4310 -v jobline-demo:/data \
  -e DEMO_MODE=1 -e TRUST_PROXY=1 -e APP_ORIGIN=https://demo.example.com -e APP_SECRET=... jobline
```

To try the image on your own computer, `-e DEMO_MODE=1 -e APP_ORIGIN=http://localhost:4310` is enough. There is no limit for each address then, only the ones for everybody together.
