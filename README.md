# Group Final

Home base for Group 1 of Monroe University IT100 46: the final project where we recommend the technology a small business needs. Live at https://cooksdigital.net.

## What the site has

* Countdown and deadlines (official deadline Friday, December 11, 2026, 5 PM Eastern)
* Our business: Fresh Press Dry Cleaners, one location
* Team list, duties table, and a shared task board
* Shared documents: drag and drop uploads up to 900 MB each, with Reviewed and Approved checkmarks for every member
* Message board with reactions (thumbs up, thumbs down, smiley, !, ?)

Everything is on one page at the root. There is no sign in, so anyone with the link can see it and download the files. Search engines are told not to list it.

## How it runs

A single Cloudflare Worker (`src/worker.js`) named `group-hub`. Files, review checkmarks, tasks and posts are stored in the Workers KV namespace bound as `HUB`. The route `*cooksdigital.net/*` sends the domain to the Worker, and `www` redirects to the bare domain.

## Deploying a change

With Wrangler: `npx wrangler deploy`

Or in the Cloudflare dashboard: Workers and Pages, group-hub, Edit code, paste `src/worker.js`, Deploy.
