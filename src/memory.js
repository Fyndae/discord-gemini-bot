import fs from 'node:fs';
import path from 'node:path';

const MAX_USER_NOTES = 50;
const MAX_CROSS_CHANNEL_LOGS = 10;
const MAX_VOCAB_WORDS = 120;

export class MemoryStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'memory.json');
    this.saveTimer = null;
    this.data = {
      channels: {},
      users: {},
      vocab: {},
    };
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        this.data = {
          channels: parsed.channels && typeof parsed.channels === 'object' ? parsed.channels : {},
          users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
          vocab: parsed.vocab && typeof parsed.vocab === 'object' ? parsed.vocab : {},
        };
      }
    } catch (err) {
      console.error('Failed to load memory.json, starting fresh:', err.message);
    }
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 300);
  }

  saveNow() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('Failed to save memory.json:', err.message);
    }
  }

  getChannelHistory(channelId) {
    if (!this.data.channels[channelId]) {
      this.data.channels[channelId] = [];
    }
    return this.data.channels[channelId];
  }

  clearChannelHistory(channelId) {
    delete this.data.channels[channelId];
    this.scheduleSave();
  }

  clearAll() {
    this.data = { channels: {}, users: {}, vocab: {} };
    this.saveNow();
  }

  learnWord(rawWord, rawMeaning, learnedFrom = 'chat') {
    const word = String(rawWord || '').trim().toLowerCase();
    const meaning = String(rawMeaning || '').trim();
    if (!word || !meaning || word.length > 40 || meaning.length > 140) return false;

    const existing = this.data.vocab[word];
    if (existing && existing.meaning.toLowerCase() === meaning.toLowerCase()) return false;

    this.data.vocab[word] = {
      word,
      meaning,
      learnedFrom,
      at: new Date().toISOString(),
    };

    const keys = Object.keys(this.data.vocab);
    if (keys.length > MAX_VOCAB_WORDS) {
      const oldest = keys.sort((a, b) => (this.data.vocab[a].at || '').localeCompare(this.data.vocab[b].at || ''));
      for (let i = 0; i < keys.length - MAX_VOCAB_WORDS; i++) {
        delete this.data.vocab[oldest[i]];
      }
    }

    this.scheduleSave();
    return true;
  }

  getVocabList() {
    return Object.values(this.data.vocab);
  }

  ensureUser(userId, displayName, username, isOwner) {
    if (!this.data.users[userId]) {
      this.data.users[userId] = {
        displayName,
        username,
        isOwner: Boolean(isOwner),
        notes: [],
        recent: [],
        lastSeen: new Date().toISOString(),
      };
    } else {
      const user = this.data.users[userId];
      user.displayName = displayName;
      user.username = username;
      user.isOwner = Boolean(isOwner);
      user.lastSeen = new Date().toISOString();
    }
    return this.data.users[userId];
  }

  recordExchange(userId, displayName, username, isOwner, channelId, whereLabel, userText, botReply) {
    const user = this.ensureUser(userId, displayName, username, isOwner);
    user.recent.push({
      channelId,
      where: whereLabel,
      user: userText.slice(0, 300),
      sushi: botReply.slice(0, 300),
      at: new Date().toISOString(),
    });
    if (user.recent.length > MAX_CROSS_CHANNEL_LOGS) {
      user.recent.splice(0, user.recent.length - MAX_CROSS_CHANNEL_LOGS);
    }
    this.scheduleSave();
  }

  addUserNotes(userId, newNotes) {
    const user = this.data.users[userId];
    if (!user || !Array.isArray(newNotes) || newNotes.length === 0) return false;

    let changed = false;
    for (const rawNote of newNotes) {
      const note = String(rawNote || '').trim();
      if (!note || note.length > 180) continue;

      const lower = note.toLowerCase();
      const duplicate = user.notes.some((existing) => existing.toLowerCase() === lower);
      if (!duplicate) {
        user.notes.push(note);
        changed = true;
      }
    }

    if (user.notes.length > MAX_USER_NOTES) {
      user.notes.splice(0, user.notes.length - MAX_USER_NOTES);
    }

    if (changed) this.scheduleSave();
    return changed;
  }

  buildMemoryContext(currentUserId, currentChannelId) {
    const sections = [];
    const currentUser = this.data.users[currentUserId];

    if (currentUser) {
      const lines = [];
      if (currentUser.notes.length > 0) {
        lines.push(`Long-term memories about ${currentUser.displayName} (@${currentUser.username}):`);
        for (const note of currentUser.notes) {
          lines.push(`- ${note}`);
        }
      }

      const otherChannelLogs = currentUser.recent.filter((entry) => entry.channelId !== currentChannelId);
      if (otherChannelLogs.length > 0) {
        lines.push(`Recent exchanges with ${currentUser.displayName} from OTHER chats (DM/other servers/channels):`);
        for (const entry of otherChannelLogs.slice(-5)) {
          lines.push(`- [${entry.where}] They said: "${entry.user}" | You said: "${entry.sushi}"`);
        }
      }

      if (lines.length > 0) {
        sections.push(lines.join('\n'));
      }
    }

    // Briefly surface other people Sushi remembers so she recognizes regulars across servers
    const knownOthers = Object.entries(this.data.users)
      .filter(([id, u]) => id !== currentUserId && (u.notes.length > 0 || u.isOwner))
      .slice(0, 8);

    if (knownOthers.length > 0) {
      const otherLines = ['Other people you remember across Discord:'];
      for (const [id, u] of knownOthers) {
        const tag = u.isOwner ? ' [OWNER/CREATOR]' : '';
        const summary = u.notes.length > 0 ? u.notes.slice(-3).join('; ') : 'no notes yet';
        otherLines.push(`- ${u.displayName} (@${u.username}, id: ${id})${tag}: ${summary}`);
      }
      sections.push(otherLines.join('\n'));
    }

    const vocabList = this.getVocabList();
    if (vocabList.length > 0) {
      const vocabLines = ['[LEARNED SLANG & VOCABULARY] (words/meanings you picked up from people — use and understand them accurately):'];
      for (const item of vocabList.slice(-40)) {
        vocabLines.push(`- "${item.word}" = ${item.meaning}`);
      }
      sections.push(vocabLines.join('\n'));
    }

    if (sections.length === 0) return '';
    return `\n\n[PERSISTENT CROSS-CHAT MEMORY]\nUse this naturally when relevant—never awkwardly read it back like a database.\n${sections.join('\n\n')}`;
  }
}
