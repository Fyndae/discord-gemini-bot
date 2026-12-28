import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, GatewayIntentBits, Partials, ChannelType } from 'discord.js';
import { GoogleGenAI } from '@google/genai';
import { MemoryStore } from './memory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN?.trim();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
const GEMINI_FALLBACK_MODELS = (process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.1-flash-lite')
  .split(',')
  .map((m) => m.trim())
  .filter((m) => m && m !== GEMINI_MODEL);
const MODEL_CHAIN = [GEMINI_MODEL, ...GEMINI_FALLBACK_MODELS];
const MEMORY_MODEL = GEMINI_FALLBACK_MODELS[0] || GEMINI_MODEL;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY?.trim() || '';
const OPENROUTER_MODELS = (process.env.OPENROUTER_MODELS || 'openrouter/free')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const GROQ_API_KEY = process.env.GROQ_API_KEY?.trim() || '';
const GROQ_MODEL = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b';
const REQUEST_TIMEOUT_MS = 18000;
const OWNER_ID = process.env.OWNER_ID?.trim() || '';
const MAX_HISTORY_TURNS = Math.max(1, Number.parseInt(process.env.MAX_HISTORY_TURNS || '20', 10) || 20);
const MAX_DISCORD_LEN = 2000;
const MAX_BURST_MESSAGES = 5;

if (!DISCORD_TOKEN) {
  console.error('Missing DISCORD_TOKEN in .env');
  process.exit(1);
}

if (!GEMINI_API_KEY) {
  console.error('Missing GEMINI_API_KEY in .env');
  process.exit(1);
}

function loadPersona() {
  const personaPath = path.join(PROJECT_ROOT, 'persona.txt');
  if (fs.existsSync(personaPath)) {
    const content = fs.readFileSync(personaPath, 'utf8').trim();
    if (content) return content;
  }
  return process.env.SYSTEM_PROMPT?.trim() || 'You are a helpful, friendly Discord assistant.';
}

const SYSTEM_INSTRUCTION = loadPersona();
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });
const memory = new MemoryStore(path.join(PROJECT_ROOT, 'data'));
const userMsgCounts = new Map();
const providerStats = {
  gemini: { ok: 0, fail: 0 },
  groq: { ok: 0, fail: 0 },
  openrouter: { ok: 0, fail: 0 },
};
let startedAt = Date.now();

const BANGLISH_REGEX = /[\u0980-\u09FF]|\b(kire|obostha|kemon|ami|tumi|tui|tor|tomar|amar|ache|nai|koro|koris|kortesi|korchi|korsi|korlam|bujhsi|bujhlam|bujhi|bolo|bolis|parbo|hobe|hoise|valo|bhalo|kharap|beshi|ekdom|ekta|khub|keno|kothay|kokhon|eta|oita|thik|paknami|pera|chap|joss|osthir|faltu|thanda|dara|mone|bhulis|mane|asholei|chai|lagbe|jabo|jabi|ashbi|khabo|bhai|vai|dost|pakhi|abar|shob|kichu|chilo|emon|tahole|kintu|nahole|jodi|tobe)\b/i;

function isBanglishOrBangla(text) {
  return BANGLISH_REGEX.test(text);
}

function getProviderOrder(userText) {
  const preferGemini = isBanglishOrBangla(userText);
  if (preferGemini) {
    return ['gemini', 'groq', 'openrouter'];
  }
  // English / general / coding: Groq first (fast 120B, saves Gemini RPM for Banglish!)
  return ['groq', 'gemini', 'openrouter'];
}

const MEMORY_CUE_REGEX = /\b(remember|memorize|forget|call me|my name|i am|i'm|i like|i love|i hate|i live|favorite|favourite|birthday|from now on|amar|nam\b|dak|bhalolage|valolage|pochondo|mone rakh|bhulis na|pakhi|means|meaning|mane\b|ortho|ortha|bolte bujhay|slang)\b/i;

function shouldExtractMemory(userId, userText) {
  if (userText.trim().length < 10) return false;
  const count = (userMsgCounts.get(userId) || 0) + 1;
  userMsgCounts.set(userId, count);
  if (MEMORY_CUE_REGEX.test(userText)) return true;
  return count % 5 === 0;
}

function getRetryDelayMs(err) {
  const status = err?.status || err?.code;
  if (status === 503) return 2500;
  if (status === 429) {
    const msg = String(err?.message || '');
    const match = msg.match(/retry in\s+([\d.]+)s/i);
    if (match) {
      return Math.min(10000, Math.ceil(Number.parseFloat(match[1]) * 1000) + 500);
    }
    return 6000;
  }
  return 0;
}

async function generateWithTimeout(payload, timeoutMs = REQUEST_TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([
      ai.models.generateContent(payload),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Model ${payload.model} timed out after ${timeoutMs}ms`);
          err.status = 504;
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function generateWithFallback(payload, models = MODEL_CHAIN) {
  let lastError;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      const response = await generateWithTimeout({ ...payload, model });
      if (i > 0) {
        console.log(`[gemini] Fallback succeeded with ${model}`);
      }
      return response;
    } catch (err) {
      lastError = err;
      const status = err?.status || err?.code;
      const isSwitchable = status === 429 || status === 503 || status === 504 || status === 404;
      if (isSwitchable && i < models.length - 1) {
        console.warn(`[gemini] ${model} failed (${status}), switching to ${models[i + 1]}...`);
        continue;
      }
      const delay = getRetryDelayMs(err);
      if (delay > 0 && i === models.length - 1) {
        console.warn(`[gemini] All models busy (${status}), retrying ${model} in ${delay}ms...`);
        await sleep(delay);
        return await generateWithTimeout({ ...payload, model });
      }
      throw err;
    }
  }
  throw lastError;
}

function trimHistory(history) {
  const maxMessages = MAX_HISTORY_TURNS * 2;
  if (history.length > maxMessages) {
    history.splice(0, history.length - maxMessages);
  }
}

function splitMessage(text, maxLength = MAX_DISCORD_LEN) {
  if (text.length <= maxLength) return [text];

  const chunks = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let splitAt = remaining.lastIndexOf('\n', maxLength);
    if (splitAt < maxLength * 0.5) {
      splitAt = remaining.lastIndexOf(' ', maxLength);
    }
    if (splitAt < maxLength * 0.5) {
      splitAt = maxLength;
    }

    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

function splitIntoBursts(text) {
  if (text.includes('```')) {
    return splitMessage(text);
  }

  const rawParts = text
    .split(/\n{2,}/)
    .flatMap((block) => {
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      const isList = lines.some((l) => /^([-*•]|\d+[.)])\s/.test(l));
      const allShort = lines.every((l) => l.length <= 80);
      if (!isList && allShort && lines.length > 1) {
        return lines;
      }
      return [block.trim()];
    })
    .filter(Boolean);

  const merged = [];
  if (rawParts.length <= MAX_BURST_MESSAGES) {
    merged.push(...rawParts);
  } else {
    merged.push(...rawParts.slice(0, MAX_BURST_MESSAGES - 1));
    merged.push(rawParts.slice(MAX_BURST_MESSAGES - 1).join('\n'));
  }

  return merged.flatMap((part) => splitMessage(part));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripBotMention(content, botId) {
  const mentionRegex = new RegExp(`<@!?${botId}>`, 'g');
  return content.replace(mentionRegex, '').trim();
}

async function isReplyToBot(message, botId) {
  if (!message.reference?.messageId) return false;
  try {
    const referenced = await message.fetchReference();
    return referenced.author?.id === botId;
  } catch {
    return false;
  }
}

async function extractAndSaveMemories(userId, displayName, username, userText, botReply) {
  if (!shouldExtractMemory(userId, userText)) return;

  const existing = memory.data.users[userId]?.notes || [];
  const prompt = [
    `Analyze this Discord exchange with "${displayName}" (@${username}).`,
    'Extract:',
    '1) "notes": genuinely durable facts about the user (max 2 short strings, each under 15 words).',
    '2) "vocab": ONLY new Banglish/slang words whose meaning is clearly explained or strongly implied by the user in this message (max 2 items, each {"word": "...", "meaning": "..."}).',
    'Return ONLY valid JSON: {"notes":[],"vocab":[]}. No markdown, no extra text.',
    `Already saved facts: ${JSON.stringify(existing.slice(-20))}`,
    `User said: ${JSON.stringify(userText)}`,
    `Sushi replied: ${JSON.stringify(botReply)}`,
  ].join('\n');

  try {
    const text = await runMemoryExtraction(prompt);
    if (!text) return;
    const raw = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const parsed = JSON.parse(raw);

    if (Array.isArray(parsed?.notes) && parsed.notes.length > 0) {
      const added = memory.addUserNotes(userId, parsed.notes);
      if (added) {
        console.log(`[memory] Saved new note(s) for ${displayName} (@${username}):`, parsed.notes);
      }
    }

    if (Array.isArray(parsed?.vocab) && parsed.vocab.length > 0) {
      for (const entry of parsed.vocab) {
        if (entry?.word && entry?.meaning) {
          const learned = memory.learnWord(entry.word, entry.meaning, displayName);
          if (learned) {
            console.log(`[vocab] Learned "${entry.word}" = "${entry.meaning}" from ${displayName}`);
          }
        }
      }
    }
  } catch {
    // Non-fatal background extraction
  }
}

async function askOpenAICompat({ provider, url, apiKey, models, systemInstruction, history, formattedUserText }) {
  const messages = [
    { role: 'system', content: systemInstruction },
    ...history.map((entry) => ({
      role: entry.role === 'model' ? 'assistant' : 'user',
      content: entry.parts.map((p) => p.text).join('\n'),
    })),
    { role: 'user', content: formattedUserText },
  ];

  let lastErr;
  for (const model of models) {
    try {
      const headers = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      };
      if (provider === 'openrouter') {
        headers['X-Title'] = 'Sushi Discord Bot';
      }

      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.7,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const err = new Error(`${provider} ${model} HTTP ${res.status}: ${body.slice(0, 180)}`);
        err.status = res.status;
        throw err;
      }

      const data = await res.json();
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) {
        throw new Error(`${provider} ${model} returned empty content`);
      }

      if (providerStats[provider]) providerStats[provider].ok++;
      console.log(`[${provider}] Replied using ${data.model || model}`);
      return text;
    } catch (err) {
      lastErr = err;
      if (providerStats[provider]) providerStats[provider].fail++;
      console.warn(`[${provider}] ${model} failed:`, err.message || err);
    }
  }
  throw lastErr;
}

async function runMemoryExtraction(prompt) {
  // Prefer OpenRouter -> Groq -> Gemini so background learning doesn't burn primary chat quota
  const order = [];
  if (OPENROUTER_API_KEY) order.push('openrouter');
  if (GROQ_API_KEY) order.push('groq');
  order.push('gemini');

  for (const provider of order) {
    try {
      if (provider === 'openrouter') {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
            'X-Title': 'Sushi Discord Bot',
          },
          body: JSON.stringify({
            model: OPENROUTER_MODELS[0],
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          providerStats.openrouter.ok++;
          return text;
        }
      } else if (provider === 'groq') {
        const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${GROQ_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: GROQ_MODEL,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          providerStats.groq.ok++;
          return text;
        }
      } else {
        const res = await generateWithTimeout({
          model: MEMORY_MODEL,
          contents: prompt,
          config: { temperature: 0.2 },
        });
        if (res.text?.trim()) {
          providerStats.gemini.ok++;
          return res.text.trim();
        }
      }
    } catch {
      if (providerStats[provider]) providerStats[provider].fail++;
    }
  }
  return '';
}

async function askGemini(channelId, userContext, userText) {
  const history = memory.getChannelHistory(channelId);
  const formattedUserText = `${userContext.label}: ${userText}`;
  const memoryBlock = memory.buildMemoryContext(userContext.userId, channelId);
  const fullSystemInstruction = `${SYSTEM_INSTRUCTION}${memoryBlock}`;

  const contents = [
    ...history,
    { role: 'user', parts: [{ text: formattedUserText }] },
  ];

  const order = getProviderOrder(userText);
  let replyText;
  let lastErr;

  for (const provider of order) {
    if (provider === 'gemini') {
      try {
        const response = await generateWithFallback({
          contents,
          config: {
            systemInstruction: fullSystemInstruction,
            temperature: 0.7,
          },
        });
        if (response.text?.trim()) {
          providerStats.gemini.ok++;
          replyText = response.text.trim();
          break;
        }
      } catch (err) {
        lastErr = err;
        providerStats.gemini.fail++;
        console.warn(`[router] gemini failed (${err?.status || err?.code}), trying next...`);
      }
    } else if (provider === 'groq' && GROQ_API_KEY) {
      try {
        replyText = await askOpenAICompat({
          provider: 'groq',
          url: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: GROQ_API_KEY,
          models: [GROQ_MODEL],
          systemInstruction: fullSystemInstruction,
          history,
          formattedUserText,
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    } else if (provider === 'openrouter' && OPENROUTER_API_KEY) {
      try {
        replyText = await askOpenAICompat({
          provider: 'openrouter',
          url: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: OPENROUTER_API_KEY,
          models: OPENROUTER_MODELS,
          systemInstruction: fullSystemInstruction,
          history,
          formattedUserText,
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
  }

  if (!replyText) {
    if (lastErr) throw lastErr;
    replyText = "I couldn't come up with a response just now.";
  }

  history.push({ role: 'user', parts: [{ text: formattedUserText }] });
  history.push({ role: 'model', parts: [{ text: replyText }] });
  trimHistory(history);
  memory.recordExchange(
    userContext.userId,
    userContext.displayName,
    userContext.username,
    userContext.isOwner,
    channelId,
    userContext.whereLabel,
    userText,
    replyText,
  );

  return replyText;
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ],
  partials: [Partials.Channel],
});

client.once('clientReady', () => {
  const extras = [
    GROQ_API_KEY ? `groq(${GROQ_MODEL})` : null,
    OPENROUTER_API_KEY ? `openrouter(${OPENROUTER_MODELS.join(', ')})` : null,
  ].filter(Boolean);
  const suffix = extras.length > 0 ? ` -> ${extras.join(' -> ')}` : '';
  console.log(`Logged in as ${client.user.tag} | Models: ${MODEL_CHAIN.join(' -> ')}${suffix} | Owner: ${OWNER_ID || 'not set'}`);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  const isDM = message.channel.type === ChannelType.DM;
  const isMentioned = message.mentions.has(client.user);
  const isReply = !isDM && !isMentioned ? await isReplyToBot(message, client.user.id) : false;

  if (!isDM && !isMentioned && !isReply) return;

  const cleanedText = stripBotMention(message.content, client.user.id);

  const lowerText = cleanedText.toLowerCase();
  const isOwner = Boolean(OWNER_ID && message.author.id === OWNER_ID);

  if (lowerText === 'reset') {
    memory.clearChannelHistory(message.channelId);
    await message.reply({ content: 'chat history cleared here. i still remember everyone tho.', allowedMentions: { repliedUser: false } });
    return;
  }

  if (lowerText === 'reset all' && isOwner) {
    memory.clearAll();
    await message.reply({ content: 'wiped all memory across every dm and server.', allowedMentions: { repliedUser: false } });
    return;
  }

  const learnMatch = cleanedText.match(/^learn\s+([^=:\n]+?)\s*(?:=|:|\bmeans\b|\bmane\b)\s*(.+)$/i);
  if (learnMatch) {
    const word = learnMatch[1].trim();
    const meaning = learnMatch[2].trim();
    const learner = message.member?.displayName || message.author.displayName || message.author.username;
    const saved = memory.learnWord(word, meaning, learner);
    await message.reply({
      content: saved
        ? `noted. "${word}" = ${meaning}\ni'll remember that`
        : `already got "${word}" saved like that`,
      allowedMentions: { repliedUser: false },
    });
    return;
  }

  if (lowerText === 'status') {
    const uptimeMin = Math.floor((Date.now() - startedAt) / 60000);
    const userCount = Object.keys(memory.data.users).length;
    const vocabCount = memory.getVocabList().length;
    const lines = [
      `**Sushi Brain Status** (up ${uptimeMin}m)`,
      `• Gemini (\`${MODEL_CHAIN.join(' -> ')}\`): ${providerStats.gemini.ok} ok / ${providerStats.gemini.fail} fail *(Banglish/Bangla primary)*`,
      `• Groq (\`${GROQ_MODEL}\`): ${GROQ_API_KEY ? `${providerStats.groq.ok} ok / ${providerStats.groq.fail} fail` : 'off'} *(English/fast primary)*`,
      `• OpenRouter (\`${OPENROUTER_MODELS.join(', ')}\`): ${OPENROUTER_API_KEY ? `${providerStats.openrouter.ok} ok / ${providerStats.openrouter.fail} fail` : 'off'} *(memory/slang + fallback)*`,
      `• Memory: ${userCount} users tracked, ${vocabCount} slang/words learned`,
    ];
    await message.reply({ content: lines.join('\n'), allowedMentions: { repliedUser: false } });
    return;
  }

  if (lowerText === 'vocab') {
    const list = memory.getVocabList();
    if (list.length === 0) {
      await message.reply({ content: "haven't saved any custom words yet\nteach me with: `learn word = meaning`", allowedMentions: { repliedUser: false } });
    } else {
      const formatted = list.slice(-20).map((v) => `• \`${v.word}\` — ${v.meaning}`).join('\n');
      await message.reply({ content: `words i've learned (${list.length} total):\n${formatted}`, allowedMentions: { repliedUser: false } });
    }
    return;
  }

  if (!cleanedText) {
    await message.reply({ content: 'Hey! Say something after tagging me and I\'ll reply.', allowedMentions: { repliedUser: false } });
    return;
  }

  const displayName = message.member?.displayName || message.author.displayName || message.author.username;
  const username = message.author.username;
  const userId = message.author.id;
  const roleLabel = isOwner ? 'OWNER/CREATOR' : 'member';
  const whereLabel = isDM
    ? 'DM'
    : `${message.guild?.name || 'server'} / #${message.channel.name || 'channel'}`;
  const userContext = {
    userId,
    displayName,
    username,
    isOwner,
    whereLabel,
    label: `[displayName: ${displayName} | username: ${username} | id: ${userId} | role: ${roleLabel} | where: ${whereLabel}]`,
  };

  // Keep the typing indicator alive while Gemini generates a response
  let typingInterval;
  try {
    await message.channel.sendTyping();
    typingInterval = setInterval(() => {
      message.channel.sendTyping().catch(() => {});
    }, 8000);

    const replyText = await askGemini(message.channelId, userContext, cleanedText);
    const bursts = splitIntoBursts(replyText);

    if (typingInterval) {
      clearInterval(typingInterval);
      typingInterval = undefined;
    }

    for (let i = 0; i < bursts.length; i++) {
      if (i === 0) {
        await message.reply({ content: bursts[i], allowedMentions: { repliedUser: false } });
      } else {
        await message.channel.sendTyping().catch(() => {});
        const delay = Math.min(1400, 450 + bursts[i].length * 22);
        await sleep(delay);
        await message.channel.send({ content: bursts[i] });
      }
    }

    // Extract durable long-term facts in the background after replying
    extractAndSaveMemories(userId, displayName, username, cleanedText, replyText).catch(() => {});
  } catch (err) {
    console.error('Error handling message:', err?.status || err?.code, err?.message || err);
    const status = err?.status || err?.code;
    const fallback = status === 429 || status === 503
      ? 'wait hold on, my brain just lagged for a sec\ntry again in like 10 seconds'
      : 'ugh something glitched on my end, say that again?';
    await message.reply({
      content: fallback,
      allowedMentions: { repliedUser: false },
    }).catch(() => {});
  } finally {
    if (typingInterval) clearInterval(typingInterval);
  }
});

client.login(DISCORD_TOKEN);
