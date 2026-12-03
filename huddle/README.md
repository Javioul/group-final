# WhenHuddle

Live at https://whenhuddle.com (huddlewhen.com redirects there). The Worker and database are still named `huddlecode`.

A standalone scheduling site built from the group hub availability calendar. Anyone can make a group and get a 6 character code. Anyone with the code can join, add their name, and tap or drag across the hours they are busy. Green hours are free for everyone, and the best times are listed under the calendar.

## Codes

Codes use only 2 to 9 and A to F (hex digits without 0 and 1). The letters O, I and L are never part of hex, so codes avoid every character that looks alike. That gives 14 characters and about 7.5 million codes. Input is not case sensitive and spaces are ignored, so `7fc 3a9` and `7FC3A9` are the same group.

## How it runs

One Cloudflare Worker (`src/worker.js`) with a D1 database bound as `DB`. The tables are created on first use. D1 is used instead of KV because the free KV plan allows only 1,000 writes a day, and every tap on the calendar is a write. Groups are deleted 60 days after their last date.

The person who makes a group gets a private admin key saved in their browser. It lets them edit the dates and hours, remove people, or delete the group.

## Deploy

`npx wrangler d1 create huddlecode`, put the id in `wrangler.toml`, then `npx wrangler deploy`.
