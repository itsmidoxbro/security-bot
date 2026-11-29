# Discord System Bot

A Node.js 20+ Discord server bot built with discord.js v14.

## Hostless setup

Add these as Hostless environment variables (do not commit secrets):

- Required: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`
- Owner-only commands: `OWNER_ID` (defaults to the configured owner ID in this project)
- Optional: `DISCORD_GUILD_ID` to register commands to one test server first
- Optional: `PREFIX` (defaults to `!`)
- Optional: `PREFIX_ALIASES` JSON map of shortcuts to commands, e.g. `{"t":"timeout","w":"warn"}`. Defaults: t=timeout, w=warn, ws=warnings, b=ban, k=kick, c=clear, s=say, r=reply, ui=userinfo
- Optional: `WELCOME_CHANNEL_ID`
- Optional: `LOG_CHANNEL_ID` to send moderation, ticket, warning, automod and staff-point logs to a channel
- Optional: `AUTOROLE_ID` role given to every new member
- Optional: `STAFF_ROLE_ID` staff role that gets mentioned when a ticket opens, and can claim and close tickets
- Optional: `BANNED_WORDS` comma-separated words removed by automod
- Optional: `STRIKE_LIMIT` (default 3) warnings before an automatic timeout, and `STRIKE_TIMEOUT_MINUTES` (default 60)
- Optional: `DATABASE_URL` for PostgreSQL-backed tickets, staff points and warnings

Then deploy using `npm start`.

## Included slash commands

`/ping`, `/help`, `/userinfo`, `/announce`, `/ticket-add`, `/say`, `/reply`, `/ban`, `/kick`, `/timeout`, `/warn`, `/warnings`, `/clear`, `/ticket-panel`, `/points`, `/addpoints`.

Prefix commands include `!ping`, `!help`, `!say`, `!reply`, `!ban`, `!kick`, `!timeout @user MINUTES [reason]`, `!warn @user reason`, `!warnings @user`, and `!clear`. Every prefix command also works with its shortcut from `PREFIX_ALIASES`.

Moderation actions and warnings post a public Arabic notice in the channel. Bot replies are in Arabic.

`/say` and `/reply` work for the owner and for any server Administrator. Staff can claim and close tickets. Moderation commands require the matching Discord permissions. `/ticket-panel` requires Manage Server. Staff points, warnings and ticket records require PostgreSQL.

Automod deletes messages with banned words and known phishing links, and logs them. Message deletions are logged too. Tickets have a Claim button for staff.

Moderation actions check role hierarchy and the bot's permissions before running, so you get a clear message instead of a Discord API error.

## Discord Developer Portal

- Enable **Server Members Intent** for welcome messages.
- Enable **Message Content Intent** for prefix commands.
- Invite the bot with the `bot` and `applications.commands` scopes and the required permissions: View Channels, Send Messages, Read Message History, Manage Channels, Ban Members, Kick Members, Moderate Members, and Manage Messages.
- Put the bot's role above roles it needs to moderate.
- Keep the bot token and database URL private. Never paste them into chat or commit them to GitHub.

## Credits

Some feature ideas (welcome embeds, reaction roles, member notes, stats channels, giveaways) were inspired by [TitanBot](https://github.com/codebymitch/TitanBot), which is MIT licensed. The code here was written for this project.
