# Veteran benefits checklist

A private, password protected checklist of benefits to sign up for after leaving the military with a 100 percent permanent and total VA rating, with Nevada benefits included. It runs at https://cooksdigital.com/scuba.

The same Worker also serves a separate private checklist at https://cooksdigital.com/brad. Its list is kept in KV under `brad:content`, not in this public repo.

This repo used to hold the IT100 Group 1 hub. That site was retired on December 27, 2026. Its last version is in the git history at commit `35612bf`, and the class reports are still in `reports/`.

## How it runs

A single Cloudflare Worker (`src/worker.js`) named `group-hub`. Routes send `cooksdigital.com/scuba*` and `cooksdigital.com/brad*` to it, and the rest of cooksdigital.com stays with the portfolio. `cooksdigital.net` also goes to it, only to redirect to the .com address. Every old hub page, file and API address returns 404.

* The password is checked on the server. Nothing from the list is sent before that.
* `SCUBA_HASH` and `BRAD_HASH` are Worker secrets holding the SHA 256 of each page's password. Each password opens only its own page. Never commit the password or the hash.
* Checks and the separation date are saved in the Workers KV namespace bound as `HUB`, under `scuba:state` and `brad:state`. The old hub data is still in that namespace, but nothing serves it.
* Search engines are told not to list it.

## Changing the password

`printf '%s' 'new password' | sha256sum`, then save the hex value with `npx wrangler secret put SCUBA_HASH` (or `BRAD_HASH`). Everyone on that page is signed out when it changes.

## Deploying a change

`npx wrangler deploy`, or paste `src/worker.js` into the Cloudflare dashboard editor for `group-hub` and click Deploy.

## Keeping it current

The list is the `LIST` array at the top of `src/worker.js`. Update `CHECKED` after confirming amounts and deadlines. VA pay changes every December and the Nevada tax exemption every July.
