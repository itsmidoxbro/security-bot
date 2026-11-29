# Discord System Bot

A Node.js 20+ Discord server bot built with discord.js v14.

## Hostless setup

Add these as Hostless environment variables (do not commit secrets):

- Required: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`
- Owner-only commands: `OWNER_ID` (defaults to the configured owner ID in this project)
- Optional: `DISCORD_GUILD_ID` to register commands to one test server first
- Optional: `PREFIX` (defaults to `!`)
- Optional: `WELCOME_CHANNEL_ID`
- Optional: `DATABASE_URL` for PostgreSQL-backed tickets and staff points

Then deploy using `npm start`.

## Included slash commands

`/ping`, `/help`, `/say`, `/reply`, `/ban`, `/kick`, `/timeout`, `/clear`, `/ticket-panel`, `/points`, `/addpoints`.

Prefix commands include `!ping`, `!help`, `!say`, `!reply`, `!ban`, `!kick`, `!timeout`, and `!clear`.

`/say` and `/reply` are owner-only. Moderation commands require the matching Discord permissions. `/ticket-panel` requires Manage Server. Staff points and ticket database records require PostgreSQL.

## Discord Developer Portal

- Enable **Server Members Intent** for welcome messages.
- Enable **Message Content Intent** for prefix commands.
- Invite the bot with the `bot` and `applications.commands` scopes and the required permissions: View Channels, Send Messages, Read Message History, Manage Channels, Ban Members, Kick Members, Moderate Members, and Manage Messages.
- Put the bot's role above roles it needs to moderate.
- Keep the bot token and database URL private. Never paste them into chat or commit them to GitHub.
