# Discord System Bot

A Node.js 20+ Discord bot built with discord.js v14.

## Setup

1. Set the environment variables in Hostless (never commit `.env` or bot tokens).
2. Required: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_PUBLIC_KEY`.
3. Set `OWNER_ID` to the Discord user ID allowed to use owner-only commands.
4. Optional: set `DISCORD_GUILD_ID` for fast guild-only slash-command registration during setup.
5. Optional but recommended: set `DATABASE_URL` to a PostgreSQL database for persistent ticket and staff-point data.
6. Deploy with `npm start`.

## Included commands

Slash commands: `/ping`, `/help`, `/say`, `/reply`, `/ban`, `/kick`, `/timeout`, `/clear`, `/ticket-panel`.

Prefix commands (default `!`): `!ping`, `!help`, `!say`, `!reply`, `!ban`, `!kick`, `!timeout`, `!clear`.

`/say` and `/reply` are owner-only. Moderation commands require the corresponding Discord permissions. Ticket panel setup requires Manage Server.

## Notes

- Enable the **Message Content Intent** in the Discord Developer Portal to use prefix commands.
- Invite the bot with `bot` and `applications.commands` scopes and the permissions it needs.
- The bot's role must be above roles it moderates.
- Do not put bot tokens or database passwords in source files or GitHub.
