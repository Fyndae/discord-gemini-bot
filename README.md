# Discord Gemini Talking Bot

A Node.js Discord bot powered by the Google AI Studio (Gemini) API using `discord.js` and `@google/genai`.

## Features
- Replies when `@mentioned`, replied to, or messaged in DMs
- Keeps rolling per-channel / per-DM conversation memory
- Custom persona loaded from `persona.txt`
- Typing indicator & automatic splitting for replies over 2000 characters
- Reset memory anytime by sending `reset` (e.g., `@YourBot reset` or `reset` in DMs)

## Setup
1. Install dependencies (if not already installed):
   ```bash
   pnpm install
   ```
2. Copy `.env.example` to `.env` and fill in your keys:
   ```bash
   cp .env.example .env
   ```
   - `DISCORD_TOKEN`: From [Discord Developer Portal](https://discord.com/developers/applications)
   - `GEMINI_API_KEY`: From [Google AI Studio](https://aistudio.google.com/apikey)
3. Enable **Message Content Intent** in your Discord app settings:
   - Developer Portal → Your App → **Bot** → **Privileged Gateway Intents** → enable **Message Content Intent**.
4. Invite the bot to your server:
   - Developer Portal → **OAuth2 → URL Generator**
   - Scopes: `bot`
   - Permissions: `Send Messages`, `Read Message History`, `View Channels`
5. Customize its personality in `persona.txt`.
6. Start the bot:
   ```bash
   pnpm start
   ```
