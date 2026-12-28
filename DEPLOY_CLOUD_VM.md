# Sushi#7807 — Cloud VM Deployment Guide & Complete Spec

This document contains everything needed to deploy and run **Sushi#7807** (Discord AI talking bot) 24/7 on a cloud VM.

## Quick Overview
- **Bot Name:** Sushi#7807 (`client_id`: `1585968589662322690`)
- **Invite URL:** `https://discord.com/oauth2/authorize?client_id=1585968589662322690&permissions=68608&scope=bot`
- **Owner / Creator:** `fyndae` (display name: `LEBU`, Discord ID: `1463888102224564399`)
- **Stack:** Node.js (ESM), `discord.js` v14, `@google/genai`, `dotenv`, `pnpm`
- **Required Discord Setting:** Developer Portal → **Bot** → enable **Message Content Intent**

## Project Structure
```text
discord-gemini-bot/
├── package.json        # Dependencies & scripts (pnpm start / pnpm dev)
├── .env.example        # Environment variable template
├── .env                # Create this on the VM with your real keys (DO NOT commit)
├── persona.txt         # Sushi's personality, free will, owner loyalty, Banglish glossary
├── src/
│   ├── index.js        # Discord client, multi-message bursts, 3-API router, commands
│   └── memory.js       # Persistent JSON memory (channels, users, cross-chat logs, slang vocab)
├── data/
│   └── memory.json     # Saved memories & learned slang (auto-created, preserved across restarts)
├── start-24x7.sh       # Detached auto-restart supervisor (logs to sushi.log)
└── stop-24x7.sh        # Stops the supervisor cleanly
```

## Smart 3-API Architecture
Every provider backs up the others automatically (18s timeout per request):
1. **Banglish / Bangla messages** → **Gemini** (`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`) → **Groq** → **OpenRouter**
2. **English / casual / coding messages** → **Groq** (`openai/gpt-oss-120b`) → **Gemini** → **OpenRouter**
3. **Background memory & slang learning** → **OpenRouter** (`openrouter/free`) → **Groq** → **Gemini**

## Features
- **Triggers:** Responds when `@mentioned`, replied to, or messaged in DMs.
- **Natural multi-message texting:** Splits casual replies into separate Discord messages (up to 5 bubbles) with typing indicator + human-like delays (`450–1400ms`). Keeps code blocks and lists intact.
- **Real user identity headers:** Passes `[displayName | username | id | role | where]` on every turn so Sushi always recognizes `fyndae` / `LEBU` (`1463888102224564399`) as the owner and cannot be fooled by fake nicknames.
- **Cross-chat persistent memory:** Tracks users by Discord ID across DMs and every server channel; saved in `data/memory.json`.
- **Self-learning Banglish/slang dictionary:** Extracts new words/meanings from real conversations (or via `learn word = meaning`) and reuses them everywhere.

## Discord Commands
- `@Sushi reset` (or `reset` in DMs) — Clears current channel history only (keeps long-term memories & vocab).
- `@Sushi reset all` *(owner only)* — Wipes all memories across every DM and server.
- `@Sushi learn word = meaning` — Instantly teaches a new Banglish/slang word (also supports `:`, `means`, `mane`).
- `@Sushi vocab` — Lists learned slang/words.
- `@Sushi status` — Shows live ok/fail counts for Gemini, Groq, OpenRouter, uptime, users tracked, and vocab count.

## Environment Variables (`.env`)
```env
DISCORD_TOKEN=your_discord_bot_token_here
GEMINI_API_KEY=your_google_ai_studio_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODELS=gemini-3.1-flash-lite

OPENROUTER_API_KEY=your_openrouter_api_key_here
OPENROUTER_MODELS=openrouter/free

GROQ_API_KEY=your_groq_api_key_here
GROQ_MODEL=openai/gpt-oss-120b

MAX_HISTORY_TURNS=20
OWNER_ID=1463888102224564399
```

*(Recommended: rotate all API keys if they were previously shared in chat.)*

## Cloud VM Setup Steps
1. Upload `sushi-bot-bundle.tar.gz` to your cloud VM and extract it:
   ```bash
   mkdir -p ~/discord-gemini-bot
   tar -xzf sushi-bot-bundle.tar.gz -C ~/discord-gemini-bot
   cd ~/discord-gemini-bot
   ```
2. Create `.env` from `.env.example` and fill in your real tokens:
   ```bash
   cp .env.example .env
   nano .env
   ```
3. Install dependencies (Node.js 18+ and `pnpm` required):
   ```bash
   pnpm install
   ```
4. Start 24/7 (choose one):
   - **Built-in supervisor:**
     ```bash
     chmod +x start-24x7.sh stop-24x7.sh
     ./start-24x7.sh
     tail -f sushi.log
     ```
   - **Or with `pm2` (recommended on Linux cloud VMs):**
     ```bash
     pm2 start src/index.js --name sushi
     pm2 save
     pm2 startup
     ```
5. Verify the log shows:
   ```text
   Logged in as Sushi#7807 | Models: gemini-3.5-flash-lite -> gemini-3.1-flash-lite -> groq(openai/gpt-oss-120b) -> openrouter(openrouter/free) | Owner: 1463888102224564399
   ```
