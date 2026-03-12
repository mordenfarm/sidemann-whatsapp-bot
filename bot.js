/**
 * Sidemann Smart Agent — whatsapp-web.js
 * Full merge: APK, AI, Voice, YouTube 10-results, List menus, Render QR server
 */

const { Client, LocalAuth, MessageMedia, List, Buttons } = require("whatsapp-web.js");
const qrcode    = require("qrcode-terminal");
const qrcodeLib = require("qrcode");
const express   = require("express");
const fs        = require("fs");
const path      = require("path");
const axios     = require("axios");
const cheerio   = require("cheerio");

const puppeteer     = require("puppeteer-extra");
const StealthPlugin = require("puppeteer-extra-plugin-stealth");
puppeteer.use(StealthPlugin());

// ─── Config ───────────────────────────────────────────────────────────────────
const PAPERS_FILE    = path.join(__dirname, "papers.json");
const USERS_FILE     = path.join(__dirname, "users.json");
const ADMIN_PASSWORD = "1677";

// ── AI Keys ───────────────────────────────────────────────────────────────────
global.GROQ_KEY       = process.env.GROQ_API_KEY || ""; // Set in Render environment variables
global.GITHUB_TOKEN   = "";
global.OPENROUTER_KEY = "";

// ─── Load / save papers ───────────────────────────────────────────────────────
function loadPapers() {
  return JSON.parse(fs.readFileSync(PAPERS_FILE, "utf8"));
}
function savePapers(papers) {
  fs.writeFileSync(PAPERS_FILE, JSON.stringify(papers, null, 2), "utf8");
}

// ─── Track users for broadcast ────────────────────────────────────────────────
function loadUsers() {
  if (!fs.existsSync(USERS_FILE)) return [];
  return JSON.parse(fs.readFileSync(USERS_FILE, "utf8"));
}
function recordUser(chatId) {
  const users = loadUsers();
  if (!users.includes(chatId)) {
    users.push(chatId);
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), "utf8");
  }
}

// ─── Sessions ─────────────────────────────────────────────────────────────────
const sessions = {};
function getSession(id) {
  if (!sessions[id]) sessions[id] = { step: "welcome", isAdmin: false };
  return sessions[id];
}
function resetSession(id) {
  const s = sessions[id] || {};
  const wasAdmin = s.isAdmin || false;
  Object.keys(s).forEach(k => delete s[k]);
  s.step    = "welcome";
  s.isAdmin = wasAdmin;
  sessions[id] = s;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function getUnique(papers, field, filters = {}) {
  return [
    ...new Set(
      papers
        .filter(p =>
          Object.entries(filters).every(([k, v]) => {
            const pv = String(p[k] ?? "").trim().toLowerCase();
            const fv = String(v  ?? "").trim().toLowerCase();
            if (!fv) return true;
            return pv === fv;
          })
        )
        .map(p => String(p[field] ?? "").trim())
        .filter(Boolean)
    ),
  ].sort();
}

// ─── UI Builders ──────────────────────────────────────────────────────────────
const DIV  = `━━━━━━━━━━━━━━━━━━━━━━`;
const DIV2 = `┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄`;

function buildMenu(header, emoji, items, hint = "") {
  const numbered = items.map((item, i) => `  *${i + 1}.* ${item}`).join("\n");
  const footer   = hint
    ? `${DIV2}\n${hint}\n💡 _Type *0* to start over_`
    : `${DIV2}\n📲 _Reply with a number_\n💡 _Type *0* to start over_`;
  return `${DIV}\n${emoji}  *${header}*\n${DIV}\n\n${numbered}\n\n${footer}`;
}

// ─── WhatsApp List Message helper ─────────────────────────────────────────────
async function sendList(client, chatId, title, body, buttonText, sections) {
  try {
    const list = new List(body, buttonText, sections, title, "Sidemann Smart Agent");
    await client.sendMessage(chatId, list);
  } catch (e) {
    console.warn("List message failed, falling back to text:", e.message);
    let txt = `*${title}*\n\n${body}\n\n`;
    sections.forEach(sec => {
      if (sec.title) txt += `*${sec.title}*\n`;
      sec.rows.forEach(r => {
        txt += `  *${r.id}.* ${r.title}${r.description ? " — " + r.description : ""}\n`;
      });
    });
    await client.sendMessage(chatId, txt);
  }
}

function buildWelcome(levels) {
  const numbered  = levels.map((l, i) => `  *${i + 1}.* ${levelEmoji(l)} ${l}`).join("\n");
  const imgOption = `  *${levels.length + 1}.* 🖼️  Image Search`;
  const ytOption  = `  *${levels.length + 2}.* 🎬  YouTube Download`;
  const apkOption = `  *${levels.length + 3}.* 📱  App Download (APK)`;
  const aiOption  = `  *${levels.length + 4}.* 🤖  Ask AI (Sidemann AI)`;
  return (
    `${DIV}\n📚  *SIDEMANN SMART AGENT*  📚\n${DIV}\n` +
    `_Your all-in-one study assistant_\n\n` +
    `👇 *What would you like to do?*\n\n` +
    `${numbered}\n${imgOption}\n${ytOption}\n${apkOption}\n${aiOption}\n\n` +
    `${DIV2}\n📲 _Reply with a number to begin_`
  );
}

function buildWelcomeListSections(levels) {
  const rows = levels.map((l, i) => ({
    id: String(i + 1),
    title: levelEmoji(l) + "  " + l,
    description: "Browse past exam papers",
  }));
  rows.push({ id: String(levels.length + 1), title: "🖼️  Image Search",       description: "Find images on the web" });
  rows.push({ id: String(levels.length + 2), title: "🎬  YouTube Download",    description: "Download videos or audio" });
  rows.push({ id: String(levels.length + 3), title: "📱  App Download (APK)",  description: "Find & download Android apps" });
  rows.push({ id: String(levels.length + 4), title: "🤖  Ask AI (Sidemann AI)",description: "Ask anything — AI will answer" });
  return [{ title: "📚 What would you like to do?", rows }];
}

function levelEmoji(level) {
  const map = { "High School": "🏫", "Polytechnic": "🏭", "University": "🎓", "Primary School": "🏫" };
  return map[level] || "📖";
}

function sublevelEmoji(sub) {
  if (!sub) return "📄";
  if (sub.includes("ZJC"))    return "🟡";
  if (sub.includes("O'Level") || sub.includes("O Level")) return "🟠";
  if (sub.includes("A'Level") || sub.includes("A Level")) return "🔴";
  return "🔷";
}

function buildConfirmation(session) {
  const sl = session.sublevel ? ` — ${session.sublevel}` : "";
  return (
    `${DIV}\n✅  *PAPER FOUND!*\n${DIV}\n\n` +
    `🎓 *Level:*    ${session.level}${sl}\n` +
    `📖 *Subject:*  ${session.subject}\n` +
    `📅 *Year:*     ${session.year}\n` +
    `📄 *Type:*     ${session.type}\n\n` +
    `${DIV2}\n⬇️  _Your PDF is coming right up..._\n🍀 *Good luck with your studies!*\n\n` +
    `💡 _Type *0* to search another paper_`
  );
}

function adminMenu() {
  const welcome = loadWelcomeImage();
  const imgStatus = welcome ? "✅ Set" : "❌ Not set";
  return (
    `${DIV}\n🔧  *ADMIN PANEL*\n${DIV}\n\n` +
    `  *1.* ➕  Add a paper\n` +
    `  *2.* 🗑️   Remove a paper\n` +
    `  *3.* 📋  List all papers\n` +
    `  *4.* 📡  Broadcast text to all users\n` +
    `  *5.* 🖼️   Broadcast image to all users\n` +
    `  *6.* 🌅  Set welcome image (${imgStatus})\n` +
    `  *7.* 🚪  Logout\n\n` +
    `${DIV2}\n📲 _Reply with a number_`
  );
}

// ─── Welcome image persistence ────────────────────────────────────────────────
const WELCOME_IMG_FILE = path.join(__dirname, "welcome_image.json");
function loadWelcomeImage() {
  if (!fs.existsSync(WELCOME_IMG_FILE)) return null;
  try { return JSON.parse(fs.readFileSync(WELCOME_IMG_FILE, "utf8")); } catch { return null; }
}
function saveWelcomeImage(data) {
  fs.writeFileSync(WELCOME_IMG_FILE, JSON.stringify(data), "utf8");
}
function clearWelcomeImage() {
  if (fs.existsSync(WELCOME_IMG_FILE)) fs.unlinkSync(WELCOME_IMG_FILE);
}

async function fetchDriveFile(fileId) {
  const url = `https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`;
  const res = await axios.get(url, {
    responseType: "arraybuffer",
    maxRedirects: 5,
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  return Buffer.from(res.data);
}

// ─── Vosk Voice Transcription ─────────────────────────────────────────────────
const VOSK_MODEL_PATH = path.join(__dirname, "vosk-model");
function voskAvailable() { return fs.existsSync(VOSK_MODEL_PATH); }

async function transcribeAudio(base64Audio, mimeType) {
  const tmpDir  = require("os").tmpdir();
  const inFile  = path.join(tmpDir, `sidemann_voice_${Date.now()}.ogg`);
  const wavFile = path.join(tmpDir, `sidemann_voice_${Date.now()}.wav`);
  fs.writeFileSync(inFile, Buffer.from(base64Audio, "base64"));
  return new Promise((resolve, reject) => {
    require("child_process").exec(
      `ffmpeg -y -i "${inFile}" -ar 16000 -ac 1 -f wav "${wavFile}"`,
      { timeout: 30000 },
      (err) => {
        if (err) { try { fs.unlinkSync(inFile); } catch {} return reject(new Error("Audio conversion failed: " + err.message)); }
        const pythonScript = `
import sys, json, wave
from vosk import Model, KaldiRecognizer
model = Model("${VOSK_MODEL_PATH.replace(/\\/g, "/")}")
wf = wave.open("${wavFile.replace(/\\/g, "/")}", "rb")
rec = KaldiRecognizer(model, wf.getframerate())
rec.SetWords(True)
results = []
while True:
    data = wf.readframes(4000)
    if len(data) == 0: break
    if rec.AcceptWaveform(data): results.append(json.loads(rec.Result()).get("text",""))
results.append(json.loads(rec.FinalResult()).get("text",""))
print(" ".join(r for r in results if r).strip())
`;
        require("child_process").exec(
          `python3 -c '${pythonScript.replace(/'/g, "'\\''")}'`,
          { timeout: 60000 },
          (pyErr, stdout, stderr) => {
            try { fs.unlinkSync(inFile); } catch {}
            try { fs.unlinkSync(wavFile); } catch {}
            if (pyErr) return reject(new Error("Vosk error: " + stderr));
            resolve(stdout.trim() || null);
          }
        );
      }
    );
  });
}

function parseVoiceCommand(transcript) {
  const t = transcript.toLowerCase().trim();
  if (/\b(youtube|video|watch|download video|play)\b/.test(t)) {
    const query = t.replace(/\b(youtube|video|watch|download video|play|download|search for|search)\b/g, "").trim();
    return { type: "youtube", query };
  }
  if (/\b(image|picture|photo|show me|find image)\b/.test(t)) {
    const query = t.replace(/\b(image|picture|photo|show me|find|search for|search|an?|the)\b/g, "").trim();
    return { type: "image", query };
  }
  if (/\b(exam|paper|past paper|revision|zimsec|zjc|o.?level|a.?level)\b/.test(t)) return { type: "menu" };
  if (/\b(go back|back|main menu|menu|home|start|hello|hi)\b/.test(t)) return { type: "reset" };
  if (t.length > 2) return { type: "search", query: t };
  return null;
}

// ─── DuckDuckGo Image Search ──────────────────────────────────────────────────
async function searchImages(query) {
  const initRes = await axios.get("https://duckduckgo.com/", {
    params: { q: query },
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36" },
    timeout: 10000,
  });
  const vqdMatch = initRes.data.match(/vqd=([^&"]+)/);
  if (!vqdMatch) throw new Error("Could not get DuckDuckGo token");
  const vqd = vqdMatch[1];
  const imgRes = await axios.get("https://duckduckgo.com/i.js", {
    params: { l: "us-en", o: "json", q: query, vqd, f: ",,,,,", p: "1" },
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
      "Referer": "https://duckduckgo.com/",
    },
    timeout: 10000,
  });
  const results = imgRes.data?.results || [];
  return results
    .filter(r => r.image && /\.(jpg|jpeg|png|webp)/i.test(r.image))
    .slice(0, 3)
    .map(r => ({ url: r.image, title: r.title || query }));
}

async function downloadImage(url) {
  const res = await axios.get(url, {
    responseType: "arraybuffer",
    timeout: 15000,
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36" },
    maxRedirects: 5,
  });
  const ct  = res.headers["content-type"] || "";
  let mime  = "image/jpeg";
  if (ct.includes("png")  || url.includes(".png"))  mime = "image/png";
  if (ct.includes("webp") || url.includes(".webp")) mime = "image/webp";
  return { buffer: Buffer.from(res.data), mime };
}

async function handleImageSearch(client, msg, query, chatId, number) {
  const send = async (content) => msg.reply(content);
  console.log(`🔍 Image search from +${number}: "${query}"`);
  await send(`${DIV}\n🔍  *IMAGE SEARCH*\n${DIV}\n\n🔎 Searching for: *${query}*\n\n_Please wait, fetching images..._ 🌐`);
  let images;
  try { images = await searchImages(query); }
  catch (err) {
    console.error("Image search error:", err.message);
    await send(`${DIV}\n⚠️ *SEARCH FAILED*\n${DIV}\n\nCould not reach DuckDuckGo. Please try again.\n\n_Type *image: your search* to retry._`);
    return;
  }
  if (images.length === 0) {
    await send(`${DIV}\n😔 *NO RESULTS*\n${DIV}\n\nNo images found for: *${query}*\n\nTry a different search term.`);
    return;
  }
  await send(`${DIV}\n🖼️  *${images.length} IMAGE${images.length > 1 ? "S" : ""} FOUND*\n${DIV}\n\n📌 Query: *${query}*\n\n_Sending now..._ 📲`);
  let sent = 0;
  for (let i = 0; i < images.length; i++) {
    try {
      const { buffer, mime } = await downloadImage(images[i].url);
      const ext      = mime.split("/")[1].replace("jpeg", "jpg");
      const fileName = `${query.replace(/\s+/g, "_")}_${i + 1}.${ext}`;
      const media    = new MessageMedia(mime, buffer.toString("base64"), fileName);
      await client.sendMessage(chatId, media);
      sent++;
      await new Promise(r => setTimeout(r, 800));
    } catch (err) { console.error(`Image ${i + 1} failed:`, err.message); }
  }
  if (sent > 0) {
    await send(`${DIV2}\n✅ *${sent} image${sent > 1 ? "s" : ""} sent!*\n\n💡 _Search again: *image: your topic*_\n📚 _Type *hi* for main menu_`);
  } else {
    await send(`${DIV}\n⚠️ *DOWNLOAD FAILED*\n${DIV}\n\nImages found but couldn't be downloaded. Try a different search.`);
  }
}

// ─── YouTube Download ─────────────────────────────────────────────────────────
const { execSync, exec } = require("child_process");
const os = require("os");

function ytDlpAvailable() {
  try { execSync("yt-dlp --version", { stdio: "ignore" }); return true; } catch { return false; }
}

async function handleYouTubeDownload(client, msg, query, format, chatId, number) {
  const send    = async (content) => msg.reply(content);
  if (!ytDlpAvailable()) {
    await send(`${DIV}\n⚠️ *YT-DLP NOT INSTALLED*\n${DIV}\n\nAsk your admin to install yt-dlp and ffmpeg.\n\n_Type *0* to go back_`);
    return;
  }
  const isUrl   = query.startsWith("http");
  const tmpDir  = os.tmpdir();
  const outTmpl = `${tmpDir}/sidemann_%(title)s.%(ext)s`;
  await send(`${DIV}\n${format === "audio" ? "🎵" : "🎬"}  *DOWNLOADING...*\n${DIV}\n\n📌 ${isUrl ? "Link" : "Search"}: ${query}\n📦 Format: ${format === "audio" ? "MP3 Audio" : "Video 360p"}\n\n_This may take a moment..._ ⏳`);
  const COMMON_FLAGS = [
    "--no-playlist", "--max-filesize 60m", "--extractor-retries 3",
    "--socket-timeout 30", "--no-check-certificate",
    "--extractor-args \"youtube:player_client=android,web\"",
  ].join(" ");
  return new Promise((resolve) => {
    let cmd;
    if (format === "audio") {
      cmd = `yt-dlp -x --audio-format mp3 --audio-quality 5 --output '${outTmpl}' ${COMMON_FLAGS} ${isUrl ? `"${query}"` : `"ytsearch1:${query}"`}`;
    } else {
      cmd = `yt-dlp -f "bestvideo[height<=360][ext=mp4]+bestaudio[ext=m4a]/best[height<=360][ext=mp4]/best[height<=360]" --merge-output-format mp4 --output '${outTmpl}' ${COMMON_FLAGS} ${isUrl ? `"${query}"` : `"ytsearch1:${query}"`}`;
    }
    exec(cmd, { timeout: 300000 }, async (err, stdout, stderr) => {
      if (err) {
        console.error("yt-dlp error:", stderr);
        let reason = "It may be age-restricted, private, or too large (>60MB).";
        if (stderr.includes("Precondition") || stderr.includes("400")) reason = "YouTube blocked this request. Try updating yt-dlp: `sudo yt-dlp -U`";
        else if (stderr.includes("max-filesize")) reason = "Video is too large (>60MB). Try audio-only instead.";
        else if (stderr.includes("Private")) reason = "This video is private or unavailable.";
        await send(`${DIV}\n❌ *DOWNLOAD FAILED*\n${DIV}\n\n${reason}\n\n💡 _Try a different link or search term_\n_Type *0* to go back_`);
        resolve(); return;
      }
      const lines  = stdout.split("\n");
      let filePath = null;
      for (const line of lines) {
        const m = line.match(/Destination:\s*(.+)/);       if (m) filePath = m[1].trim();
        const m2 = line.match(/\[Merger\] Merging formats into "(.+)"/); if (m2) filePath = m2[1].trim();
        const m3 = line.match(/\[ExtractAudio\] Destination:\s*(.+)/);  if (m3) filePath = m3[1].trim();
      }
      if (!filePath || !fs.existsSync(filePath)) {
        const files = fs.readdirSync(tmpDir).filter(f => f.startsWith("sidemann_"))
          .map(f => ({ f, t: fs.statSync(`${tmpDir}/${f}`).mtimeMs })).sort((a, b) => b.t - a.t);
        if (files.length > 0) filePath = `${tmpDir}/${files[0].f}`;
      }
      if (!filePath || !fs.existsSync(filePath)) {
        await send(`${DIV}\n❌ *FILE NOT FOUND*\n${DIV}\n\nDownload seemed to work but file was lost. Please try again.\n\n_Type *0* to go back_`);
        resolve(); return;
      }
      const sizeMB = (fs.statSync(filePath).size / 1024 / 1024).toFixed(1);
      const fileName = filePath.split("/").pop();
      const mime     = format === "audio" ? "audio/mpeg" : "video/mp4";
      await send(`${DIV}\n✅ *DOWNLOAD READY*\n${DIV}\n\n📁 ${fileName}\n📦 Size: ${sizeMB} MB\n📤 _Sending now..._`);
      try {
        const media = new MessageMedia(mime, fs.readFileSync(filePath).toString("base64"), fileName);
        await client.sendMessage(chatId, media, { sendMediaAsDocument: true });
        console.log(`✅ YT file sent to +${number}: ${fileName} (${sizeMB}MB)`);
      } catch (sendErr) {
        await send(`${DIV}\n⚠️ *SEND FAILED*\n${DIV}\n\nFile too large for WhatsApp (${sizeMB}MB).\n\n💡 _Try audio-only — it's much smaller_`);
      }
      try { fs.unlinkSync(filePath); } catch {}
      resolve();
    });
  });
}

// ─── YouTube Info & Channel helpers ──────────────────────────────────────────
function formatViews(n) {
  if (!n) return "N/A"; n = parseInt(n);
  if (n >= 1e9) return (n / 1e9).toFixed(1) + "B views";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M views";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "K views";
  return n + " views";
}
function formatDuration(secs) {
  if (!secs) return "N/A"; secs = parseInt(secs);
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  if (h > 0) return `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
  return `${m}:${String(s).padStart(2,"0")}`;
}
function estimateSize(durationSecs, format) {
  if (!durationSecs) return "Unknown";
  const kbps = format === "audio" ? 128 : 400;
  return ((kbps * 1000 / 8) * parseInt(durationSecs) / 1024 / 1024).toFixed(1) + " MB";
}
async function ytGetInfo(query) {
  const isUrl = query.startsWith("http");
  const src   = isUrl ? `"${query}"` : `"ytsearch1:${query}"`;
  const cmd   = `yt-dlp --dump-json --no-playlist --skip-download ${src}`;
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 30000 }, (err, stdout) => {
      if (err || !stdout.trim()) return reject(err || new Error("No output"));
      try { resolve(JSON.parse(stdout.trim().split("\n")[0])); } catch (e) { reject(e); }
    });
  });
}
async function ytSearch10(query) {
  const cmd = `yt-dlp --dump-json --no-playlist --skip-download --flat-playlist "ytsearch10:${query}"`;
  return new Promise((resolve) => {
    exec(cmd, { timeout: 30000 }, (err, stdout) => {
      if (err && !stdout.trim()) return resolve([]);
      const results = [];
      for (const line of stdout.trim().split("\n").filter(Boolean)) {
        try { results.push(JSON.parse(line)); } catch {}
      }
      resolve(results);
    });
  });
}
async function ytGetChannel(query) {
  const isUrl = query.startsWith("http");
  const src   = isUrl ? `"${query}"` : `"https://www.youtube.com/@${query.replace(/^@/, "")}"`;
  const cmd   = `yt-dlp --dump-json --playlist-end 50 --skip-download --flat-playlist ${src}`;
  return new Promise((resolve, reject) => {
    exec(cmd, { timeout: 60000 }, (err, stdout) => {
      if (err && !stdout.trim()) return reject(err);
      const videos = [];
      for (const line of stdout.trim().split("\n").filter(Boolean)) {
        try { videos.push(JSON.parse(line)); } catch {}
      }
      resolve(videos);
    });
  });
}


// ─── APK Search ───────────────────────────────────────────────────────────────
async function searchApks(query) {
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.5",
  };

  // 1. Uptodown
  try {
    const res = await axios.get(`https://en.uptodown.com/android/search?query=${encodeURIComponent(query)}`, { timeout: 15000, headers });
    const $   = cheerio.load(res.data);
    const results = [];
    $("div#search-results div.item, div.search-result, article.item").each((i, el) => {
      if (results.length >= 10) return;
      const $el = $(el);
      const title = $el.find(".name, h3, .app-name").first().text().trim();
      const ver   = $el.find(".version, .info span").first().text().trim() || "latest";
      const href  = $el.find("a").first().attr("href") || "";
      if (!title || !href) return;
      results.push({ title, developer: "—", version: ver, link: href.startsWith("http") ? href : `https://en.uptodown.com${href}`, source: "uptodown" });
    });
    if (results.length === 0) {
      $("a[href*='uptodown.com/android']").each((i, el) => {
        if (results.length >= 8) return;
        const href  = $(el).attr("href") || "";
        const title = $(el).attr("title") || $(el).text().trim();
        if (!title || title.length < 2 || href.includes("search") || href.includes("#")) return;
        if (!/[a-z0-9\-]+\.en\.uptodown\.com\/android$/.test(href)) return;
        results.push({ title, developer: "—", version: "latest", link: href, source: "uptodown" });
      });
    }
    if (results.length > 0) { console.log(`✅ Uptodown: ${results.length}`); return results; }
  } catch (e) { console.warn("Uptodown failed:", e.message); }

  // 2. APKCombo
  try {
    const res = await axios.get(`https://apkcombo.com/search/?q=${encodeURIComponent(query)}`, { timeout: 15000, headers });
    const $   = cheerio.load(res.data);
    const results = [];
    $(".search-result-item, .app-item, article").each((i, el) => {
      if (results.length >= 10) return;
      const $el   = $(el);
      const title = $el.find(".app-name, .title, h2, h3").first().text().trim();
      const ver   = $el.find(".app-version, .version").first().text().trim() || "latest";
      let href    = $el.find("a[href*='/download']").first().attr("href") || $el.find("a").first().attr("href") || "";
      if (!title || !href) return;
      if (!href.startsWith("http")) href = `https://apkcombo.com${href}`;
      results.push({ title, developer: "—", version: ver, link: href, source: "apkcombo" });
    });
    if (results.length > 0) { console.log(`✅ APKCombo: ${results.length}`); return results; }
  } catch (e) { console.warn("APKCombo failed:", e.message); }

  // 3. APKPure
  try {
    const res = await axios.get(`https://apkpure.net/search?q=${encodeURIComponent(query)}`, { timeout: 15000, headers });
    const $   = cheerio.load(res.data);
    const results = [];
    $(".search-dl-btn, .apk-item, .search-res-item, li.search-item").each((i, el) => {
      if (results.length >= 10) return;
      const $el   = $(el);
      const title = $el.find(".name, h2, h3, .title").first().text().trim();
      const ver   = $el.find(".ver, .version").first().text().trim() || "latest";
      let href    = $el.find("a").first().attr("href") || "";
      if (!title || !href) return;
      if (!href.startsWith("http")) href = `https://apkpure.net${href}`;
      results.push({ title, developer: "—", version: ver, link: href, source: "apkpure" });
    });
    if (results.length > 0) { console.log(`✅ APKPure: ${results.length}`); return results; }
  } catch (e) { console.warn("APKPure failed:", e.message); }

  // 4. APKMirror
  try {
    const res = await axios.get(`https://www.apkmirror.com/?post_type=app_release&searchtype=apk&s=${encodeURIComponent(query)}`, {
      timeout: 15000, headers: { ...headers, "Referer": "https://www.apkmirror.com/" },
    });
    const $   = cheerio.load(res.data);
    const results = [];
    $(".appRowTitle a, h5.appRowTitle a").each((i, el) => {
      if (results.length >= 10) return;
      const title = $(el).text().trim();
      const href  = $(el).attr("href") || "";
      if (!title || !href || title.length < 2) return;
      results.push({ title, developer: "—", version: "latest", link: href.startsWith("http") ? href : `https://www.apkmirror.com${href}`, source: "apkmirror" });
    });
    if (results.length > 0) { console.log(`✅ APKMirror: ${results.length}`); return results; }
  } catch (e) { console.warn("APKMirror failed:", e.message); }

  // 5. Google Play → APKCombo
  try {
    const res  = await axios.get(`https://play.google.com/store/search?q=${encodeURIComponent(query)}&c=apps&hl=en`, { timeout: 15000, headers });
    const $    = cheerio.load(res.data);
    const results = [];
    const seen = new Set();
    $("a[href*='/store/apps/details']").each((i, el) => {
      if (results.length >= 10) return;
      const href    = $(el).attr("href") || "";
      const idMatch = href.match(/id=([^&]+)/);
      if (!idMatch) return;
      const id = idMatch[1];
      if (seen.has(id)) return; seen.add(id);
      const title = $(el).attr("aria-label") || $(el).text().trim() || id;
      if (!title || title.length < 2) return;
      results.push({ title: title.slice(0, 50), developer: "—", version: "latest", link: `https://apkcombo.com/apk-downloader/?package=${id}`, packageId: id, source: "playstore" });
    });
    if (results.length > 0) { console.log(`✅ Play Store: ${results.length}`); return results; }
  } catch (e) { console.warn("Play Store failed:", e.message); }

  return [];
}

async function getApkDownloadLink(appPageUrl) {
  console.log(`🌐 Headless browser for: ${appPageUrl}`);
  let browser;
  try {
    browser = await puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
    });
    const page = await browser.newPage();
    let foundUrl = null;
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36");

    const SKIP_PATTERNS = [/\.(woff2?|ttf|eot|otf|css|js|png|jpg|jpeg|gif|svg|ico|mp4|webp|json|xml)(\?|$)/i, /fonts\.(gstatic|googleapis)\.com/i, /analytics|tracking|gtm|fbq|beacon/i];
    const APK_PATTERNS  = [/\.apk(\?|$|#)/i, /\/downloading\//i, /download\.php\?/i, /dw\d*\.uptodown\.com\//i, /\/b\/APK\//i, /apkcombo\.com\/dl\//i, /cloudfront\.net.*\.apk/i];

    await page.setRequestInterception(true);
    page.on("request", req => {
      const url = req.url(), rt = req.resourceType();
      if (!foundUrl && APK_PATTERNS.some(p => p.test(url))) { foundUrl = url; console.log(`🎯 APK: ${url.slice(0,100)}`); }
      if (["image","font","stylesheet","media","other"].includes(rt)) { try { req.abort(); } catch {} return; }
      try { req.continue(); } catch {}
    });
    page.on("response", res => {
      if (foundUrl) return;
      const ct  = (res.headers()["content-type"] || "").toLowerCase();
      const url = res.url();
      const isApkContent = ct.includes("application/vnd.android") || ct.includes("application/octet-stream") || ct.includes("application/zip");
      const isApkUrl     = APK_PATTERNS.some(p => p.test(url));
      const isSkip       = SKIP_PATTERNS.some(p => p.test(url));
      if (!isSkip && (isApkContent || isApkUrl)) { foundUrl = url; console.log(`🎯 APK response: ${url.slice(0,100)}`); }
    });

    await page.goto(appPageUrl, { waitUntil: "domcontentloaded", timeout: 40000 });
    await new Promise(r => setTimeout(r, 3000));
    if (foundUrl) { await browser.close(); return foundUrl; }

    // Uptodown
    if (appPageUrl.includes("uptodown.com")) {
      await page.evaluate(() => {
        const btn = document.querySelector("#detail-download-button, a.button.download, a[data-url*='download']");
        if (btn) { btn.click(); return; }
        const all = [...document.querySelectorAll("a.button,a.btn,.download-btn a")];
        for (const a of all) { if (/download/i.test(a.textContent || a.className)) { a.click(); return; } }
      });
      await Promise.race([page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 10000 }), new Promise(r => setTimeout(r, 5000))]).catch(() => {});
      await new Promise(r => setTimeout(r, 2000));
      if (foundUrl) { await browser.close(); return foundUrl; }
      const dlUrl = await page.evaluate(() => {
        const sels = ["a#download-link","a.btn.download","a[href*='/download/'][href*='.apk']","a[data-url*='.apk']"];
        for (const s of sels) { const el = document.querySelector(s); if (el) return el.href || el.dataset.url || null; }
        for (const a of [...document.querySelectorAll("a[href]")]) { if (/\.apk(\?|$)/i.test(a.href)) return a.href; }
        return /\/download(\/\d+)?$/.test(location.pathname) ? location.href : null;
      });
      if (dlUrl) {
        await page.goto(dlUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
        await new Promise(r => setTimeout(r, 3000));
        if (foundUrl) { await browser.close(); return foundUrl; }
        const finalUrl = page.url();
        if (APK_PATTERNS.some(p => p.test(finalUrl))) { await browser.close(); return finalUrl; }
      }
    }

    // APKCombo
    if (appPageUrl.includes("apkcombo.com")) {
      await new Promise(r => setTimeout(r, 7000));
      if (foundUrl) { await browser.close(); return foundUrl; }
      const dlUrl = await page.evaluate(() => {
        const sels = ["a.download-start-btn","a.btn-download","a[href*='/downloading/']","a[href*='.apk']",".download-btn a"];
        for (const s of sels) { const el = document.querySelector(s); if (el) return el.href || null; }
        return null;
      });
      if (dlUrl) {
        await page.goto(dlUrl, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
        await new Promise(r => setTimeout(r, 3000));
        if (foundUrl) { await browser.close(); return foundUrl; }
        const finalUrl = page.url();
        if (APK_PATTERNS.some(p => p.test(finalUrl))) { await browser.close(); return finalUrl; }
      }
    }

    // APKPure
    if (appPageUrl.includes("apkpure")) {
      await page.evaluate(() => { const btn = document.querySelector("a.download-start-btn,.download-btn a,#download_link"); if (btn) btn.click(); });
      await new Promise(r => setTimeout(r, 8000));
      if (foundUrl) { await browser.close(); return foundUrl; }
      const dlUrl = await page.evaluate(() => { const el = document.querySelector("a[href*='.apk'],a#download-link,a.download-start-btn"); return el ? el.href : null; });
      if (dlUrl) { await browser.close(); return dlUrl; }
    }

    // APKMirror
    if (appPageUrl.includes("apkmirror.com")) {
      const variantUrl = await page.evaluate(() => { const el = document.querySelector(".variants-table a[href*='/download/'],a[href*='/apk/'][href*='/download/']"); return el ? el.href : null; });
      if (variantUrl) {
        await page.goto(variantUrl, { waitUntil: "domcontentloaded", timeout: 30000 });
        await new Promise(r => setTimeout(r, 2000));
        await page.evaluate(() => { const btn = document.querySelector("a[href*='download.php'],a.downloadButton"); if (btn) btn.click(); });
        await new Promise(r => setTimeout(r, 5000));
        if (foundUrl) { await browser.close(); return foundUrl; }
        const dlUrl = await page.evaluate(() => { const el = document.querySelector("a[href*='download.php'],a.downloadButton"); return el ? el.href : null; });
        if (dlUrl) { await browser.close(); return dlUrl; }
      }
    }

    // Generic
    const genericUrl = await page.evaluate(() => {
      for (const a of [...document.querySelectorAll("a[href]")]) { if (/\.apk(\?|$)/i.test(a.href) || /\/downloading\//i.test(a.href)) return a.href; }
      return null;
    });
    if (genericUrl) { await browser.close(); return genericUrl; }
    await browser.close(); return null;
  } catch (e) {
    console.error("Headless browser error:", e.message);
    if (browser) await browser.close().catch(() => {});
    return null;
  }
}

async function downloadApk(url) {
  const headers = { "User-Agent": "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Safari/537.36", "Referer": url, "Accept": "*/*" };
  let finalUrl = url;
  try {
    const head = await axios.head(url, { maxRedirects: 10, timeout: 30000, headers, validateStatus: () => true });
    finalUrl = head.request?.res?.responseUrl || head.config?.url || url;
  } catch {}
  const res = await axios.get(finalUrl, { responseType: "arraybuffer", timeout: 180000, maxRedirects: 10, headers });
  const buf = Buffer.from(res.data);
  const isPK = buf[0] === 0x50 && buf[1] === 0x4B;
  if (!isPK) {
    const ct = res.headers["content-type"] || "";
    if (ct.includes("text/html") || buf.length < 10000) throw new Error(`Not a valid APK (${buf.length} bytes, type: ${ct})`);
  }
  return buf;
}

async function handleAppSearch(client, msg, query, chatId, number, session) {
  const send = async (content) => msg.reply(content);
  console.log(`📱 App search from +${number}: "${query}"`);
  await send(`${DIV}\n📱  *APP SEARCH*\n${DIV}\n\n🔎 Searching for: *${query}*\n\n_Please wait..._ 🌐`);
  let results;
  try { results = await searchApks(query); }
  catch (err) {
    console.error("APK search error:", err.message);
    await send(`${DIV}\n⚠️ *SEARCH FAILED*\n${DIV}\n\nCould not search. Please try again.\n\n_Type *app: name* to retry_`);
    return;
  }
  if (!results || results.length === 0) {
    await send(`${DIV}\n😔 *NO RESULTS*\n${DIV}\n\nNo apps found for: *${query}*\n\nTry a different name.\n_e.g. app: VLC_`);
    return;
  }
  session.apkResults = results;
  session.step       = "apk_pick";
  const rows = results.slice(0, 10).map((app, i) => ({ id: String(i + 1), title: app.title.slice(0, 24), description: `v${app.version}` }));
  rows.push({ id: "back", title: "🏠  Main menu", description: "" });
  try {
    await sendList(client, chatId, `📱 ${results.length} APPS FOUND`, `Results for: *${query}*\nTap an app to download it 👇`, "📱 Pick an App", [{ title: "Search Results", rows }]);
  } catch (e) {
    const lines = results.slice(0, 10).map((app, i) => `*${i + 1}.* ${app.title}\n     🏷️ v${app.version}`).join("\n\n");
    await send(`${DIV}\n📱 *${results.length} APPS FOUND*\n${DIV}\n\n${lines}\n\n${DIV2}\n_Reply with a number to download_\n_Type *0* for main menu_`);
  }
}

async function handleApkDownload(client, msg, app, chatId, number) {
  const send = async (content) => msg.reply(content);
  await send(`${DIV}\n📱  *DOWNLOADING APP*\n${DIV}\n\n📌 *${app.title}*\n🏷️ Version: ${app.version}\n🔍 Source: ${app.source}\n\n_Step 1/3: Finding download link..._ 🔗`);
  let downloadUrl = null;
  try { downloadUrl = await getApkDownloadLink(app.link); } catch (err) { console.error("APK link fetch error:", err.message); }
  if (!downloadUrl && app.packageId) {
    try { downloadUrl = await getApkDownloadLink(`https://apkcombo.com/apk-downloader/?package=${app.packageId}`); } catch {}
  }
  if (!downloadUrl) {
    await send(
      `${DIV}\n⚠️ *COULD NOT AUTO-DOWNLOAD*\n${DIV}\n\n*${app.title}* — download link could not be extracted.\n\n🌐 *Download manually:*\n\n  📥 ${app.link}\n\n` +
      `  🔗 https://en.uptodown.com/android/search?query=${encodeURIComponent(app.title)}\n` +
      `  🔗 https://apkcombo.com/search/?q=${encodeURIComponent(app.title)}\n` +
      `  🔗 https://apkpure.net/search?q=${encodeURIComponent(app.title)}\n\n` +
      `💡 _Type *0* to go back_`
    );
    return;
  }
  await send(`_Step 2/3: Downloading APK file..._ ⬇️\n_This may take 1–2 minutes..._`);
  let apkBuffer;
  try { apkBuffer = await downloadApk(downloadUrl); }
  catch (err) {
    console.error("APK download error:", err.message);
    await send(`${DIV}\n⚠️ *DOWNLOAD FAILED*\n${DIV}\n\nThe file could not be downloaded.\n\n🌐 *Use this direct link:*\n${downloadUrl}\n\n_Type *0* to go back_`);
    return;
  }
  const sizeMB   = (apkBuffer.length / 1024 / 1024).toFixed(1);
  const fileName = `${app.title.replace(/[^a-zA-Z0-9]/g, "_")}_v${app.version}.apk`;
  if (apkBuffer.length > 64 * 1024 * 1024) {
    await send(`${DIV}\n⚠️ *FILE TOO LARGE*\n${DIV}\n\n*${app.title}* is *${sizeMB} MB* — WhatsApp limit is 64MB.\n\n🌐 *Download directly:*\n${downloadUrl}\n\n_Type *0* to go back_`);
    return;
  }
  await send(`_Step 3/3: Sending file..._ 📤\n📦 Size: *${sizeMB} MB*`);
  try {
    const media = new MessageMedia("application/vnd.android.package-archive", apkBuffer.toString("base64"), fileName);
    await client.sendMessage(chatId, media, { sendMediaAsDocument: true });
    console.log(`📱 APK sent to +${number}: ${fileName} (${sizeMB}MB)`);
    await send(`${DIV}\n✅ *APP SENT!*\n${DIV}\n\n📌 *${app.title}*\n📦 *${sizeMB} MB*\n\n_Install from Downloads. Enable "Install from unknown sources" if prompted._\n\n💡 _Type *0* to go back_`);
  } catch (sendErr) {
    console.error("APK send error:", sendErr.message);
    await send(`${DIV}\n⚠️ *SEND FAILED*\n${DIV}\n\nDownloaded (${sizeMB} MB) but WhatsApp rejected it.\n\n🌐 *Use this direct link:*\n${downloadUrl}\n\n_Type *0* to go back_`);
  }
}


// ─── Sidemann AI Chat ─────────────────────────────────────────────────────────
async function askSidemannAI(question, history = []) {
  const messages = [
    { role: "system", content: "You are a helpful study assistant for students. Give clear, well-structured answers. Avoid excessive markdown." },
    ...history.map(h => ({ role: h.role === "model" ? "assistant" : "user", content: h.text })),
    { role: "user", content: question },
  ];
  const sources = [
    async () => {
      if (!process.env.GROQ_API_KEY && !global.GROQ_KEY) throw new Error("No Groq key");
      const key = process.env.GROQ_API_KEY || global.GROQ_KEY;
      const res = await axios.post("https://api.groq.com/openai/v1/chat/completions",
        { model: "llama-3.1-8b-instant", messages, max_tokens: 1024 },
        { headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" }, timeout: 30000 });
      return res.data.choices[0].message.content;
    },
    async () => {
      if (!process.env.GITHUB_TOKEN && !global.GITHUB_TOKEN) throw new Error("No GitHub token");
      const key = process.env.GITHUB_TOKEN || global.GITHUB_TOKEN;
      const res = await axios.post("https://models.inference.ai.azure.com/chat/completions",
        { model: "gpt-4o-mini", messages, max_tokens: 1024 },
        { headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" }, timeout: 30000 });
      return res.data.choices[0].message.content;
    },
    async () => {
      const h = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
        "Accept": "text/event-stream", "Content-Type": "application/json",
        "Referer": "https://duckduckgo.com/", "Origin": "https://duckduckgo.com",
        "x-vqd-accept": "1", "Cookie": "dcm=3",
      };
      const status = await axios.get("https://duckduckgo.com/duckchat/v1/status", { headers: h, timeout: 10000 });
      const vqd = status.headers["x-vqd-4"] || status.headers["x-vqd-hash-1"];
      if (!vqd) throw new Error("No VQD token");
      const chatRes = await axios.post("https://duckduckgo.com/duckchat/v1/chat",
        { model: "gpt-4o-mini", messages },
        { headers: { ...h, "x-vqd-4": vqd }, timeout: 60000, responseType: "text" });
      let text = "";
      for (const line of String(chatRes.data).split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const json = trimmed.slice(5).trim();
        if (json === "[DONE]") break;
        try { text += JSON.parse(json)?.message || ""; } catch {}
      }
      if (!text.trim()) throw new Error("Empty DDG response");
      return text.trim();
    },
    async () => {
      if (!process.env.OPENROUTER_KEY && !global.OPENROUTER_KEY) throw new Error("No OpenRouter key");
      const key = process.env.OPENROUTER_KEY || global.OPENROUTER_KEY;
      const res = await axios.post("https://openrouter.ai/api/v1/chat/completions",
        { model: "meta-llama/llama-3.3-8b-instruct:free", messages, max_tokens: 1024 },
        { headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": "https://sidemann.bot", "X-Title": "Sidemann Smart Agent" }, timeout: 30000 });
      return res.data.choices[0].message.content;
    },
  ];
  for (let i = 0; i < sources.length; i++) {
    try {
      console.log(`🤖 Trying AI source ${i + 1}/${sources.length}...`);
      const answer = await sources[i]();
      if (answer && answer.trim().length > 10) { console.log(`✅ AI source ${i + 1} succeeded`); return answer.trim(); }
    } catch (e) { console.warn(`⚠️ AI source ${i + 1} failed: ${e.message}`); }
  }
  throw new Error("All AI sources failed");
}

async function handleAiQuestion(client, msg, question, chatId, number, session) {
  const send = async (content) => msg.reply(content);
  console.log(`🤖 AI question from +${number}: "${question.slice(0, 80)}"`);
  await send(`${DIV}\n🤖  *SIDEMANN AI*\n${DIV}\n\n💭 _Thinking..._ ⏳`);
  let answer;
  try {
    const history = (session.aiHistory || []).slice(-20);
    answer = await askSidemannAI(question, history);
    if (!session.aiHistory) session.aiHistory = [];
    session.aiHistory.push({ role: "user",  text: question });
    session.aiHistory.push({ role: "model", text: answer });
  } catch (err) {
    console.error("AI error:", err.message);
    await send(`${DIV}\n⚠️ *AI ERROR*\n${DIV}\n\nCould not get a response. Please try again.\n\n_Type *0* to go back_`);
    return;
  }
  const formatted = answer
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/#{1,6}\s*(.+)/g, "*$1*")
    .replace(/`{3}[\s\S]*?`{3}/g, m => m.replace(/`/g, ""))
    .replace(/`(.+?)`/g, "_$1_")
    .trim();
  const MAX = 3000;
  if (formatted.length > MAX) {
    const chunks = [];
    let remaining = formatted;
    while (remaining.length > 0) {
      let chunk = remaining.slice(0, MAX);
      const lastNL = chunk.lastIndexOf("\n");
      if (lastNL > MAX * 0.7) chunk = chunk.slice(0, lastNL);
      chunks.push(chunk); remaining = remaining.slice(chunk.length).trim();
    }
    for (let i = 0; i < chunks.length; i++) {
      await send((i === 0 ? `${DIV}\n🤖 *SIDEMANN AI SAYS:*\n${DIV}\n\n` : "") + chunks[i] +
        (i === chunks.length - 1 ? `\n\n${DIV2}\n💬 _Ask a follow-up or new question_\n_Type *clear* to reset | *0* to go back_` : ""));
      await new Promise(r => setTimeout(r, 500));
    }
  } else {
    await send(`${DIV}\n🤖 *SIDEMANN AI SAYS:*\n${DIV}\n\n${formatted}\n\n${DIV2}\n💬 _Ask a follow-up or new question_\n_Type *clear* to reset | *0* to go back_`);
  }
  session.step = "ai_chat";
}

// ─── Admin handler ────────────────────────────────────────────────────────────
async function handleAdminMenu(client, msg, chatId, choice, session) {
  const send   = async (content) => msg.reply(content);
  const papers = loadPapers();

  if (session.step === "admin_add") {
    if (session.rawText === "0") { session.step = "admin_menu"; await send(`❌ *Cancelled.*\n\n` + adminMenu()); return; }
    const steps    = ["level","sublevel","subject","year","type","fileId"];
    const stepNum  = { level:1, sublevel:2, subject:3, year:4, type:5, fileId:6 };
    const prompts  = {
      level:    `📚 *Level*\ne.g. High School, Polytechnic`,
      sublevel: `🗂️ *Sublevel* _(optional)_\ne.g. ZJC, O'Level, A'Level\nSend *-* to skip`,
      subject:  `📖 *Subject / Course*\ne.g. Mathematics, Accountancy`,
      year:     `📅 *Year*\ne.g. 2023`,
      type:     `📄 *Paper / Module Type*\ne.g. Paper 1, Module 3`,
      fileId:   `🔗 *Google Drive File ID*\nThe long string between */d/* and */view*`,
    };
    const current = session.adminStep;
    const idx     = steps.indexOf(current);
    session.newPaper[current] = session.rawText === "-" ? "" : session.rawText;
    const nextIdx = idx + 1;
    if (nextIdx < steps.length) {
      const next = steps[nextIdx]; session.adminStep = next;
      await send(`${DIV}\n➕ *ADD PAPER — Step ${stepNum[next]}/6*\n${DIV}\n\n${prompts[next]}\n\n${DIV2}\n_Send 0 to cancel_`);
    } else {
      papers.push(session.newPaper); savePapers(papers);
      const p = session.newPaper; const sl = p.sublevel ? ` (${p.sublevel})` : "";
      session.step = "admin_menu";
      await send(`${DIV}\n✅ *PAPER ADDED*\n${DIV}\n\n📚 ${p.level}${sl}\n📖 ${p.subject}\n📅 ${p.year}\n📄 ${p.type}\n🔗 ${p.fileId || "❌ Not set"}\n\n` + adminMenu());
    }
    return;
  }
  if (session.step === "admin_remove") {
    if (session.rawText === "0") { session.step = "admin_menu"; await send(`❌ *Cancelled.*\n\n` + adminMenu()); return; }
    const num = parseInt(session.rawText);
    if (isNaN(num) || num < 1 || num > papers.length) { await send(`⚠️ Invalid number. Send the number from the list, or *0* to cancel.`); return; }
    const removed = papers.splice(num - 1, 1)[0]; savePapers(papers);
    const sl = removed.sublevel ? ` (${removed.sublevel})` : "";
    session.step = "admin_menu";
    await send(`${DIV}\n🗑️ *REMOVED*\n${DIV}\n\n${removed.level}${sl} | ${removed.subject} | ${removed.year} | ${removed.type}\n\n` + adminMenu());
    return;
  }
  if (session.step === "admin_broadcast") {
    if (session.rawText === "0") { session.step = "admin_menu"; await send(`❌ *Cancelled.*\n\n` + adminMenu()); return; }
    const users = loadUsers();
    if (users.length === 0) { session.step = "admin_menu"; await send(`📭 No users yet.\n\n` + adminMenu()); return; }
    await send(`📡 _Sending to ${users.length} users..._`);
    let sent = 0, failed = 0;
    for (const userId of users) {
      try { await client.sendMessage(userId, `${DIV}\n📢  *SIDEMANN SMART AGENT UPDATE*\n${DIV}\n\n${session.rawText}\n\n${DIV2}\n_Reply *hi* to search papers_`); sent++; await new Promise(r => setTimeout(r, 1200)); }
      catch { failed++; }
    }
    session.step = "admin_menu";
    await send(`${DIV}\n📡 *BROADCAST DONE*\n${DIV}\n\n✅ Sent: *${sent}*\n❌ Failed: *${failed}*\n\n` + adminMenu());
    return;
  }
  if (session.step === "admin_broadcast_image") {
    if (session.rawText === "0") { session.step = "admin_menu"; await send(`❌ *Cancelled.*\n\n` + adminMenu()); return; }
    if (!msg.hasMedia) { await send(`⚠️ Please *send an image* (not text).\n_Or send *0* to cancel._`); return; }
    await send(`📡 _Downloading your image..._`);
    const media = await msg.downloadMedia(); const users = loadUsers(); const caption = session.broadcastCaption || "";
    await send(`📡 _Broadcasting to ${users.length} users..._`);
    let sent = 0, failed = 0;
    for (const userId of users) {
      try {
        await client.sendMessage(userId, media, { caption: caption ? `${DIV}\n📢 *SIDEMANN SMART AGENT*\n${DIV}\n\n${caption}\n\n${DIV2}\n_Reply *hi* to search papers_` : `${DIV}\n📢 *SIDEMANN SMART AGENT UPDATE*\n${DIV}\n_Reply *hi* to search papers_` });
        sent++; await new Promise(r => setTimeout(r, 1500));
      } catch { failed++; }
    }
    session.step = "admin_menu";
    await send(`${DIV}\n📡 *IMAGE BROADCAST DONE*\n${DIV}\n\n✅ Sent: *${sent}*\n❌ Failed: *${failed}*\n\n` + adminMenu());
    return;
  }
  if (session.step === "admin_broadcast_image_caption") {
    session.broadcastCaption = session.rawText === "-" ? "" : session.rawText;
    session.step = "admin_broadcast_image";
    await send(`${DIV}\n🖼️ *BROADCAST IMAGE*\n${DIV}\n\nNow *send the image* you want to broadcast.\n\n${DIV2}\n_Send 0 to cancel_`);
    return;
  }
  if (session.step === "admin_set_welcome_image") {
    if (session.rawText === "0") { session.step = "admin_menu"; await send(`❌ *Cancelled.*\n\n` + adminMenu()); return; }
    if (session.rawText.toLowerCase() === "clear") { clearWelcomeImage(); session.step = "admin_menu"; await send(`🗑️ *Welcome image cleared.*\n\n` + adminMenu()); return; }
    if (!msg.hasMedia) { await send(`⚠️ Please *send an image*.\n_Or send *clear* to remove, or *0* to cancel._`); return; }
    await send(`⏳ _Saving welcome image..._`);
    const media = await msg.downloadMedia();
    saveWelcomeImage({ data: media.data, mimetype: media.mimetype, filename: media.filename || "welcome.jpg" });
    session.step = "admin_menu";
    await send(`${DIV}\n✅ *WELCOME IMAGE SAVED*\n${DIV}\n\nEvery user who says *hi* will now receive this image.\n\n` + adminMenu());
    return;
  }
  if (session.step === "admin_menu") {
    if (choice === 0) { session.step = "admin_add"; session.adminStep = "level"; session.newPaper = {}; await send(`${DIV}\n➕ *ADD PAPER — Step 1/6*\n${DIV}\n\n📚 *Level*\ne.g. High School, Polytechnic\n\n${DIV2}\n_Send 0 to cancel_`); return; }
    if (choice === 1) {
      if (papers.length === 0) { await send(`📭 No papers yet.\n\n` + adminMenu()); return; }
      const lines = papers.map((p, i) => { const sl = p.sublevel ? ` (${p.sublevel})` : ""; const has = p.fileId && p.fileId !== "PASTE_GOOGLE_DRIVE_FILE_ID_HERE" ? "✅" : "❌"; return `${has} *${i + 1}.* ${p.level}${sl} | ${p.subject} | ${p.year} | ${p.type}`; });
      for (let i = 0; i < lines.length; i += 30) await send(`${DIV}\n📋 *PAPERS ${i+1}–${Math.min(i+30,lines.length)} of ${lines.length}*\n${DIV}\n\n` + lines.slice(i,i+30).join("\n"));
      session.step = "admin_remove"; await send(`🗑️ _Reply with the *number* to remove, or *0* to cancel._`); return;
    }
    if (choice === 2) {
      if (papers.length === 0) { await send(`📭 No papers yet.\n\n` + adminMenu()); return; }
      const lines = papers.map((p, i) => { const sl = p.sublevel ? ` (${p.sublevel})` : ""; const has = p.fileId && p.fileId !== "PASTE_GOOGLE_DRIVE_FILE_ID_HERE" ? "✅" : "❌"; return `${has} *${i + 1}.* ${p.level}${sl} | ${p.subject} | ${p.year} | ${p.type}`; });
      for (let i = 0; i < lines.length; i += 30) await send(`${DIV}\n📋 *PAPERS ${i+1}–${Math.min(i+30,lines.length)} of ${lines.length}*\n${DIV}\n\n` + lines.slice(i,i+30).join("\n"));
      await send(adminMenu()); return;
    }
    if (choice === 3) { session.step = "admin_broadcast"; await send(`${DIV}\n📡 *BROADCAST TEXT*\n${DIV}\n\nType your message.\n\n${DIV2}\n_Send 0 to cancel_`); return; }
    if (choice === 4) { session.step = "admin_broadcast_image_caption"; await send(`${DIV}\n🖼️ *BROADCAST IMAGE*\n${DIV}\n\nStep 1/2 — Type a *caption* (or send *-* to skip).\n${DIV2}\n_Send 0 to cancel_`); return; }
    if (choice === 5) {
      session.step = "admin_set_welcome_image";
      const current = loadWelcomeImage();
      await send(`${DIV}\n🌅 *WELCOME IMAGE*\n${DIV}\n\nCurrent: ${current ? "✅ Set" : "❌ Not set"}\n\n*Send an image* to set it, *clear* to remove it.\n${DIV2}\n_Send 0 to cancel_`); return;
    }
    if (choice === 6) { session.isAdmin = false; session.step = "welcome"; await send(`🚪 *Logged out.*\n\n_Type *hi* to use Sidemann Smart Agent._`); return; }
    await send(`⚠️ Please choose 1–7.\n\n` + adminMenu());
  }
}


// ─── Main message handler ─────────────────────────────────────────────────────
async function handleMessage(client, msg) {
  if (msg.from === "status@broadcast") return;
  if (msg.from.endsWith("@g.us")) return;
  if (msg.fromMe) return;

  const session0        = getSession(msg.from);
  const isMediaOnly     = msg.hasMedia && !msg.body;
  const isAdminMediaStep = session0.isAdmin && ["admin_broadcast_image","admin_set_welcome_image"].includes(session0.step);
  const isVoiceNote     = msg.hasMedia && (msg.type === "ptt" || msg.type === "audio");

  if (isMediaOnly && !isAdminMediaStep && !isVoiceNote) return;
  if (!msg.body && !isAdminMediaStep && !isVoiceNote) return;

  const chatId  = msg.from;
  const number  = chatId.replace("@c.us", "");
  const rawText = (msg.body || "").trim();
  const text    = rawText.toLowerCase();

  console.log(`📨 From: +${number} | ${msg.hasMedia ? "[MEDIA]" : ""} "${rawText}"`);
  recordUser(chatId);

  const send = async (content) => { await msg.reply(content); console.log(`✅ Replied to +${number}`); };
  const session = getSession(chatId);
  session.rawText = rawText;
  const choice    = parseInt(text) - 1;

  // ── Voice note ────────────────────────────────────────────────────────────
  if (isVoiceNote && !session.isAdmin) {
    if (!voskAvailable()) {
      await send(`${DIV}\n🎤 *VOICE NOTES*\n${DIV}\n\nVoice recognition is not set up yet.\n\n_Ask the admin to install the Vosk model._`);
      return;
    }
    await send(`${DIV}\n🎤 *VOICE NOTE*\n${DIV}\n\n_Listening..._ 👂`);
    let transcript;
    try { const media = await msg.downloadMedia(); transcript = await transcribeAudio(media.data, media.mimetype); }
    catch (e) { console.error("Transcription error:", e.message); await send(`${DIV}\n❌ *COULD NOT PROCESS*\n${DIV}\n\nCould not understand the voice note. Please speak clearly and try again, or type your message.`); return; }
    if (!transcript) { await send(`${DIV}\n🎤 *VOICE NOTE*\n${DIV}\n\n😕 Could not make out what you said.\n\n_Please speak clearly or type instead._`); return; }
    console.log(`🎤 Transcript from +${number}: "${transcript}"`);
    await send(`${DIV}\n🎤 *I HEARD:*\n${DIV}\n\n"_${transcript}_"\n\n${DIV2}\n_Processing..._ ⚙️`);
    const cmd = parseVoiceCommand(transcript);
    if (!cmd) {
      await send(`${DIV}\n🤔 *NOT SURE WHAT TO DO*\n${DIV}\n\nI heard: "_${transcript}_"\n\nTry saying:\n  • _"search photosynthesis video"_\n  • _"image computer diagram"_\n  • _"exam papers"_\n  • _"main menu"_`);
      return;
    }
    if (cmd.type === "reset" || cmd.type === "menu") {
      resetSession(chatId); const lvls = getUnique(loadPapers(), "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return;
    }
    if (cmd.type === "image" && cmd.query) { await handleImageSearch(client, msg, cmd.query, chatId, number); return; }
    if (cmd.type === "youtube" && cmd.query) {
      await send(`${DIV}\n🎬 *YOUTUBE*\n${DIV}\n\n🔎 Searching for: *${cmd.query}*\n\n_Please wait..._ ⏳`);
      const vtResults = await ytSearch10(cmd.query);
      if (!vtResults || vtResults.length === 0) { await send(`❌ No videos found. Try typing your search instead.`); return; }
      session.ytSearchResults = vtResults; session.ytQuery = cmd.query;
      const vtRows = vtResults.slice(0,10).map((v,i) => ({ id:String(i+1), title:(v.title||"Unknown").slice(0,24), description:`${formatViews(v.view_count)}  ⏱️ ${formatDuration(v.duration)}` }));
      vtRows.push({ id:"more", title:"🔄  Search again", description:"" });
      vtRows.push({ id:"back", title:"🏠  Main menu",    description:"" });
      try { await sendList(client, chatId, `🎬 ${vtResults.length} RESULTS`, `Results for: *${cmd.query}*\nTap a video to download`, "🎬 Pick a Video", [{ title:"YouTube Results", rows: vtRows }]); }
      catch (e) { const lines = vtResults.slice(0,10).map((v,i) => `*${i+1}.* ${(v.title||"?").slice(0,50)}\n     👁️ ${formatViews(v.view_count)}  ⏱️ ${formatDuration(v.duration)}`).join("\n\n"); await send(`${DIV}\n🎬 *${vtResults.length} RESULTS*\n${DIV}\n\n${lines}\n\n${DIV2}\n_Reply with a number_`); }
      session.step = "yt_pick"; return;
    }
    if (cmd.type === "search" && cmd.query) {
      await send(`${DIV}\n🔍 *SEARCH*\n${DIV}\n\nI heard: "_${transcript}_"\n\nWhat would you like to do?\n\n  *1.* 🖼️  Find images\n  *2.* 🎬  Search YouTube\n  *3.* 🏠  Main menu\n\n${DIV2}\n📲 _Reply with a number_`);
      session.voiceQuery = cmd.query; session.step = "voice_action"; return;
    }
    return;
  }

  // ── Voice action choice ───────────────────────────────────────────────────
  if (session.step === "voice_action") {
    const q = session.voiceQuery || "";
    if (choice === 0) { await handleImageSearch(client, msg, q, chatId, number); session.step = "welcome"; return; }
    if (choice === 1) { session.ytQuery = q; session.step = "yt_format"; await send(`${DIV}\n🎬 *YOUTUBE*\n${DIV}\n\n🔎 Searching: *${q}*\n\n  *1.* 🎵 Audio\n  *2.* 🎬 Video\n\n📲 _Reply 1 or 2_`); return; }
    resetSession(chatId); const lvls2 = getUnique(loadPapers(), "level"); session.levels = lvls2; session.step = "level"; await send(buildWelcome(lvls2)); return;
  }

  // ── Admin password ────────────────────────────────────────────────────────
  if (rawText === ADMIN_PASSWORD && !session.isAdmin) { session.isAdmin = true; session.step = "admin_menu"; await send(`${DIV}\n🔐 *ADMIN ACCESS GRANTED*\n${DIV}\n\n` + adminMenu()); return; }

  // ── Admin flow ────────────────────────────────────────────────────────────
  if (session.isAdmin) { await handleAdminMenu(client, msg, chatId, choice, session); return; }

  // ── Welcome image on greet ────────────────────────────────────────────────
  const GREET_WORDS = ["hi","hello","hey","hie","start","menu"];
  if (GREET_WORDS.includes(text)) {
    const welcomeImg = loadWelcomeImage();
    if (welcomeImg) {
      try {
        const media = new MessageMedia(welcomeImg.mimetype, welcomeImg.data, welcomeImg.filename);
        await client.sendMessage(chatId, media, { caption: `${DIV}\n👋 *Welcome to Sidemann Smart Agent!*\n${DIV}\n_Getting the menu ready..._` });
        console.log(`🌅 Welcome image sent to +${number}`);
      } catch (e) { console.error("Welcome image failed:", e.message); }
    }
  }

  // ── Shortcut triggers ─────────────────────────────────────────────────────
  const imageMatch = rawText.match(/^(?:image|img|search)\s*:\s*(.+)/i);
  if (imageMatch) { await handleImageSearch(client, msg, imageMatch[1].trim(), chatId, number); return; }

  const appMatch = rawText.match(/^(?:app|apk|download app)\s*:\s*(.+)/i);
  if (appMatch) { await handleAppSearch(client, msg, appMatch[1].trim(), chatId, number, session); return; }

  const aiMatch = rawText.match(/^(?:ask|ai|sidemann)\s*:\s*(.+)/i);
  if (aiMatch) { await handleAiQuestion(client, msg, aiMatch[1].trim(), chatId, number, session); return; }

  // ── Reset ─────────────────────────────────────────────────────────────────
  const RESET_WORDS = ["0","hi","hello","start","menu","hie","hey"];
  if (RESET_WORDS.includes(text)) resetSession(chatId);

  const papers = loadPapers();
  const numericInput = !isNaN(parseInt(text));

  // ── Welcome ───────────────────────────────────────────────────────────────
  if (session.step === "welcome") {
    const levels = getUnique(papers, "level"); session.levels = levels; session.step = "level";
    try {
      await sendList(client, chatId, "📚 SIDEMANN SMART AGENT", "Your all-in-one study assistant\nChoose an option below 👇", "📋 Open Menu", buildWelcomeListSections(levels));
    } catch (e) { await send(buildWelcome(levels)); }
    return;
  }

  // ── Level ─────────────────────────────────────────────────────────────────
  if (session.step === "level") {
    const totalOptions = (session.levels || []).length + 4;
    if (!numericInput || choice < 0 || choice >= totalOptions) { await send(`⚠️ *Invalid input.*\n\nPlease reply with a number between *1* and *${totalOptions}*.\n\n_Type *hi* to start over._`); return; }

    if (choice === session.levels.length) {
      session.step = "image_search";
      await send(`${DIV}\n🖼️  *IMAGE SEARCH*\n${DIV}\n\nType what you want to search for:\n\n📌 *Examples:*\n  • computer system diagram\n  • photosynthesis process\n  • human heart anatomy\n\n${DIV2}\n✏️ _Type your search below:_\n💡 _Type *0* to go back_`);
      return;
    }
    if (choice === session.levels.length + 1) {
      session.step = "yt_input";
      await send(`${DIV}\n🎬  *YOUTUBE*\n${DIV}\n\n  *1.* 🔍  Search a video\n  *2.* 📺  Browse a channel's latest videos\n\n${DIV2}\n📲 _Reply with 1 or 2_\n💡 _Type *0* to go back_`);
      return;
    }
    if (choice === session.levels.length + 2) {
      session.step = "apk_search";
      await send(`${DIV}\n📱  *APP DOWNLOAD*\n${DIV}\n\nType the *name of the app* you want:\n\n📌 *Examples:*\n  • WhatsApp\n  • VLC\n  • Spotify\n  • Zoom\n\n${DIV2}\n✏️ _Type the app name below:_\n💡 _Type *0* to go back_`);
      return;
    }
    if (choice === session.levels.length + 3) {
      session.step = "ai_chat"; session.aiHistory = [];
      await send(`${DIV}\n🤖  *SIDEMANN AI*\n${DIV}\n\nAsk me *anything* — homework help, explanations, essays, coding...\n\n📌 *Examples:*\n  • Explain photosynthesis simply\n  • What is the quadratic formula?\n  • Write a short essay on climate change\n\n${DIV2}\n✏️ _Type your question below:_\n💡 _Type *0* to go back | *clear* to reset chat_`);
      return;
    }

    session.level = session.levels[choice];
    const sublevels = getUnique(papers, "sublevel", { level: session.level });
    if (sublevels.length > 0) {
      session.sublevels = sublevels; session.step = "sublevel";
      const icon = session.level === "Polytechnic" ? "🏭" : "🏫";
      await send(buildMenu(`${session.level}`, icon, sublevels, `📲 _Reply with a number_\n💡 _Type *0* to start over_`));
    } else {
      session.sublevel = ""; await goToSubject(session, papers, send);
    }
    return;
  }

  // ── Image search steps ────────────────────────────────────────────────────
  if (session.step === "image_search") {
    if (text === "0") { resetSession(chatId); const levels = getUnique(loadPapers(), "level"); session.levels = levels; session.step = "level"; await send(buildWelcome(levels)); return; }
    await handleImageSearch(client, msg, rawText, chatId, number);
    session.step = "image_search_again"; return;
  }
  if (session.step === "image_search_again") {
    await send(`${DIV}\n🖼️  *IMAGE SEARCH*\n${DIV}\n\n  *1.* 🔍  Search again\n  *2.* 🏠  Go back to main menu\n\n${DIV2}\n📲 _Reply with a number_`);
    session.step = "image_search_menu"; return;
  }
  if (session.step === "image_search_menu") {
    if (choice === 0) { session.step = "image_search"; await send(`${DIV}\n🖼️  *IMAGE SEARCH*\n${DIV}\n\n✏️ _Type your next search below:_\n💡 _Type *0* to go back_`); return; }
    if (choice === 1) { resetSession(chatId); const levels = getUnique(loadPapers(), "level"); session.levels = levels; session.step = "level"; await send(buildWelcome(levels)); return; }
    await send(`⚠️ Please reply with *1* or *2*.`); return;
  }

  // ── YouTube ───────────────────────────────────────────────────────────────
  if (session.step === "yt_input") {
    if (text === "0") { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    if (choice === 0) { session.step = "yt_search_query"; await send(`${DIV}\n🔍  *VIDEO SEARCH*\n${DIV}\n\nType a *video title* or paste a *YouTube link*:\n\n${DIV2}\n✏️ _Type below:_\n💡 _Type *0* to go back_`); return; }
    if (choice === 1) { session.step = "yt_channel_query"; await send(`${DIV}\n📺  *CHANNEL BROWSER*\n${DIV}\n\nType a *channel name* or paste a *channel URL*:\n\n📌 Examples:\n  • MrBeast\n  • @kurzgesagt\n\n${DIV2}\n✏️ _Type below:_\n💡 _Type *0* to go back_`); return; }
    await send(`${DIV}\n🎬  *YOUTUBE*\n${DIV}\n\n  *1.* 🔍  Search a video\n  *2.* 📺  Browse a channel\n\n${DIV2}\n📲 _Reply with 1 or 2_\n💡 _Type *0* to go back_`); return;
  }

  if (session.step === "yt_search_query") {
    if (text === "0") { session.step = "yt_input"; await send(`${DIV}\n🎬  *YOUTUBE*\n${DIV}\n\n  *1.* 🔍  Search a video\n  *2.* 📺  Browse a channel\n\n${DIV2}\n📲 _Reply with 1 or 2_`); return; }
    session.ytQuery = rawText;
    const isUrl = rawText.startsWith("http");
    await send(`${DIV}\n🔍 *SEARCHING YOUTUBE...*\n${DIV}\n\n_Looking up: *${rawText}*_ ⏳`);
    if (isUrl) {
      let info; try { info = await ytGetInfo(rawText); } catch (e) { info = null; }
      if (!info) { await send(`${DIV}\n❌ *NOT FOUND*\n${DIV}\n\nCould not fetch that link.\n\n_Type *0* to go back_`); return; }
      session.ytSearchResults = [info];
      const dur = formatDuration(info.duration), views = formatViews(info.view_count);
      const audioSz = estimateSize(info.duration,"audio"), videoSz = estimateSize(info.duration,"video");
      const title = (info.title||"Unknown").slice(0,60);
      try {
        await sendList(client, chatId, "🎬 VIDEO FOUND", `📌 *${title}*\n⏱️ ${dur}  👁️ ${views}\n\n📦 Audio ~${audioSz}  |  Video ~${videoSz}`, "📥 Choose Format",
          [{ title:"Download Options", rows:[{id:"1",title:"🎵  Audio MP3",description:`~${audioSz}`},{id:"2",title:"🎬  Video 360p",description:`~${videoSz}`},{id:"3",title:"🔍  Search again",description:""},{id:"4",title:"🏠  Main menu",description:""}] }]);
      } catch(e) { await send(`${DIV}\n🎬  *VIDEO FOUND*\n${DIV}\n\n📌 *${title}*\n⏱️ ${dur}  👁️ ${views}\n\n📦 Audio ~${audioSz}  |  Video ~${videoSz}\n\n  *1.* 🎵  Audio MP3\n  *2.* 🎬  Video 360p\n  *3.* 🔍  Search again\n  *4.* 🏠  Main menu\n\n📲 _Reply with a number_`); }
      session.step = "yt_format"; return;
    }
    const results = await ytSearch10(rawText);
    if (!results || results.length === 0) { await send(`${DIV}\n❌ *NO RESULTS*\n${DIV}\n\nNo videos found for: *${rawText}*\n\n_Type a different search or *0* to go back_`); return; }
    session.ytSearchResults = results;
    const rows = results.slice(0,10).map((v,i) => ({ id:String(i+1), title:(v.title||"Unknown").slice(0,24), description:`${formatViews(v.view_count)}  ⏱️ ${formatDuration(v.duration)}` }));
    rows.push({ id:"more", title:"🔄  Search again", description:"Different query" });
    rows.push({ id:"back", title:"🏠  Main menu",    description:"" });
    try { await sendList(client, chatId, `🎬 ${results.length} RESULTS`, `Results for: *${rawText}*\nTap a video to select it 👇`, "🎬 Pick a Video", [{ title:"YouTube Results", rows }]); }
    catch(e) { const lines2 = results.slice(0,10).map((v,i) => `*${i+1}.* ${(v.title||"?").slice(0,50)}\n     👁️ ${formatViews(v.view_count)}  ⏱️ ${formatDuration(v.duration)}`).join("\n\n"); await send(`${DIV}\n🎬 *${results.length} RESULTS*\n${DIV}\n\n${lines2}\n\n${DIV2}\n_Reply with a number to select_`); }
    session.step = "yt_pick"; return;
  }

  if (session.step === "yt_pick") {
    if (text === "0" || text === "back") { resetSession(chatId); const lvls = getUnique(papers,"level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    if (text === "more" || text === "search again") { session.step = "yt_search_query"; await send(`${DIV}\n🔍  *VIDEO SEARCH*\n${DIV}\n\n✏️ _Type a new search:_\n💡 _Type *0* to go back_`); return; }
    const results2 = session.ytSearchResults || [];
    const idx = parseInt(text) - 1;
    if (isNaN(idx) || idx < 0 || idx >= results2.length) { await send(`⚠️ Please pick *1–${Math.min(results2.length,10)}*, type *more* to search again, or *0* for main menu.`); return; }
    const picked = results2[idx];
    const vidUrl = picked.url || picked.webpage_url || `https://www.youtube.com/watch?v=${picked.id}`;
    session.ytQuery = vidUrl;
    const dur = formatDuration(picked.duration), views = formatViews(picked.view_count);
    const audioSz = estimateSize(picked.duration,"audio"), videoSz = estimateSize(picked.duration,"video");
    const title = (picked.title||"Unknown").slice(0,60);
    try {
      await sendList(client, chatId, "🎬 DOWNLOAD FORMAT", `📌 *${title}*\n⏱️ ${dur}  👁️ ${views}\n\n📦 Audio ~${audioSz}  |  Video ~${videoSz}`, "📥 Choose Format",
        [{ title:"Download Options", rows:[{id:"1",title:"🎵  Audio MP3",description:`~${audioSz}`},{id:"2",title:"🎬  Video 360p",description:`~${videoSz}`},{id:"3",title:"🔍  Search again",description:""},{id:"4",title:"🏠  Main menu",description:""}] }]);
    } catch(e) { await send(`${DIV}\n🎬  *VIDEO SELECTED*\n${DIV}\n\n📌 *${title}*\n⏱️ ${dur}  👁️ ${views}\n\n📦 Audio ~${audioSz}  |  Video ~${videoSz}\n\n  *1.* 🎵  Audio MP3\n  *2.* 🎬  Video 360p\n  *3.* 🔍  Search again\n  *4.* 🏠  Main menu\n\n📲 _Reply with a number_`); }
    session.step = "yt_format"; return;
  }

  if (session.step === "yt_format") {
    if (text === "0" || choice === 3) { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    if (choice === 2) { session.step = "yt_search_query"; await send(`${DIV}\n🔍  *VIDEO SEARCH*\n${DIV}\n\n✏️ _Type a new search or link:_\n💡 _Type *0* to go back_`); return; }
    if (choice === 0) { await handleYouTubeDownload(client, msg, session.ytQuery, "audio", chatId, number); }
    else if (choice === 1) { await handleYouTubeDownload(client, msg, session.ytQuery, "video", chatId, number); }
    else { await send(`⚠️ Please reply with *1*, *2*, *3*, or *4*.`); return; }
    await send(`${DIV}\n🎬  *YOUTUBE*\n${DIV}\n\n  *1.* 🔍  Search another video\n  *2.* 📺  Browse a channel\n  *3.* 🏠  Main menu\n\n${DIV2}\n📲 _Reply with a number_`);
    session.step = "yt_after"; return;
  }

  if (session.step === "yt_channel_query") {
    if (text === "0") { session.step = "yt_input"; await send(`${DIV}\n🎬  *YOUTUBE*\n${DIV}\n\n  *1.* 🔍  Search a video\n  *2.* 📺  Browse a channel\n\n${DIV2}\n📲 _Reply with 1 or 2_`); return; }
    session.ytChannel = rawText;
    await send(`${DIV}\n📺 *LOADING CHANNEL...*\n${DIV}\n\n_Fetching latest 50 videos from: *${rawText}*_ ⏳\n\n_This may take 10–20 seconds..._`);
    let videos; try { videos = await ytGetChannel(rawText); } catch (e) { console.error("ytGetChannel error:", e.message); await send(`${DIV}\n❌ *CHANNEL NOT FOUND*\n${DIV}\n\nCould not find that channel.\n\n_Type *0* to go back_`); return; }
    if (videos.length === 0) { await send(`${DIV}\n😔 *NO VIDEOS FOUND*\n${DIV}\n\n_Type *0* to go back_`); return; }
    session.ytChannelVideos = videos;
    const chunk = 25;
    for (let i = 0; i < Math.min(videos.length, 50); i += chunk) {
      const slice = videos.slice(i, i + chunk);
      const lines = slice.map((v, idx) => { const n = i + idx + 1; return `*${n}.* ${(v.title || "Unknown").slice(0, 50)}\n     👁️ ${formatViews(v.view_count)}  ⏱️ ${formatDuration(v.duration)}`; }).join("\n\n");
      await send(`${DIV}\n📺 *${rawText.toUpperCase()} — Videos ${i+1}–${Math.min(i+chunk, videos.length)}*\n${DIV}\n\n${lines}`);
      await new Promise(r => setTimeout(r, 500));
    }
    await send(`${DIV2}\nReply with a *video number* to download it\n  *0* — go back to main menu`);
    session.step = "yt_channel_pick"; return;
  }

  if (session.step === "yt_channel_pick") {
    if (text === "0") { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    const videos = session.ytChannelVideos || [];
    if (!numericInput || choice < 0 || choice >= videos.length) { await send(`⚠️ Please reply with a number between *1* and *${Math.min(videos.length, 50)}*.`); return; }
    const picked = videos[choice];
    const vidUrl = picked.url || picked.webpage_url || `https://www.youtube.com/watch?v=${picked.id}`;
    session.ytQuery = vidUrl;
    const dur = formatDuration(picked.duration), views = formatViews(picked.view_count);
    const title = (picked.title || "Unknown").slice(0, 60);
    const audioSz = estimateSize(picked.duration, "audio"), videoSz = estimateSize(picked.duration, "video");
    await send(`${DIV}\n🎬  *VIDEO SELECTED*\n${DIV}\n\n📌 *${title}*\n👁️ ${views}  ⏱️ ${dur}\n\n${DIV2}\n📦 *Estimated size:*\n  🎵 Audio MP3 — ~${audioSz}\n  🎬 Video 360p — ~${videoSz}\n\n  *1.* 🎵  Download Audio MP3\n  *2.* 🎬  Download Video 360p\n  *3.* 🏠  Main menu\n\n${DIV2}\n📲 _Reply with a number_`);
    session.step = "yt_format"; return;
  }

  if (session.step === "yt_after") {
    if (choice === 0) { session.step = "yt_search_query"; await send(`${DIV}\n🔍  *VIDEO SEARCH*\n${DIV}\n\n✏️ _Type a video title or link:_\n💡 _Type *0* to go back_`); return; }
    if (choice === 1) { session.step = "yt_channel_query"; await send(`${DIV}\n📺  *CHANNEL BROWSER*\n${DIV}\n\n✏️ _Type channel name or URL:_\n💡 _Type *0* to go back_`); return; }
    resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return;
  }

  // ── AI chat ───────────────────────────────────────────────────────────────
  if (session.step === "ai_chat") {
    if (text === "0") { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    if (text === "clear") { session.aiHistory = []; await send(`${DIV}\n🤖  *AI CHAT*\n${DIV}\n\n🗑️ _Chat history cleared._\n\nAsk your next question:`); return; }
    await handleAiQuestion(client, msg, rawText, chatId, number, session); return;
  }

  // ── APK steps ─────────────────────────────────────────────────────────────
  if (session.step === "apk_search") {
    if (text === "0") { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    await handleAppSearch(client, msg, rawText, chatId, number, session); return;
  }
  if (session.step === "apk_pick") {
    if (text === "0" || text === "back") { resetSession(chatId); const lvls = getUnique(papers, "level"); session.levels = lvls; session.step = "level"; await send(buildWelcome(lvls)); return; }
    const apkResults = session.apkResults || [];
    const idx = parseInt(text) - 1;
    if (isNaN(idx) || idx < 0 || idx >= apkResults.length) { await send(`⚠️ Please pick *1–${Math.min(apkResults.length, 10)}*, or type *0* for main menu.`); return; }
    await handleApkDownload(client, msg, apkResults[idx], chatId, number);
    await send(`${DIV}\n📱  *APP DOWNLOAD*\n${DIV}\n\n  *1.* 🔍  Search another app\n  *2.* 🏠  Main menu\n\n${DIV2}\n📲 _Reply with a number_`);
    session.step = "apk_after"; return;
  }
  if (session.step === "apk_after") {
    if (choice === 0) { session.step = "apk_search"; await send(`${DIV}\n📱  *APP SEARCH*\n${DIV}\n\n✏️ _Type the app name:_\n💡 _Type *0* for main menu_`); return; }
    resetSession(chatId); const lvls3 = getUnique(papers, "level"); session.levels = lvls3; session.step = "level"; await send(buildWelcome(lvls3)); return;
  }

  // ── Exam paper flow ───────────────────────────────────────────────────────
  if (session.step === "sublevel") {
    if (!numericInput || choice < 0 || choice >= (session.sublevels || []).length) { await send(`⚠️ *Invalid input.*\n\nPlease reply with a number between *1* and *${(session.sublevels || []).length}*.\n\n_Type *hi* to start over._`); return; }
    session.sublevel = session.sublevels[choice]; await goToSubject(session, papers, send); return;
  }
  if (session.step === "subject") {
    if (!numericInput || choice < 0 || choice >= (session.subjects || []).length) { await send(`⚠️ *Invalid input.*\n\nPlease reply with a number between *1* and *${(session.subjects || []).length}*.\n\n_Type *hi* to start over._`); return; }
    session.subject = session.subjects[choice];
    const years = getUnique(papers, "year", { level: session.level, ...(session.sublevel ? { sublevel: session.sublevel } : {}), subject: session.subject });
    session.years = years; session.step = "year";
    await send(buildMenu(`${session.subject} — Choose a Year`, "📅", years)); return;
  }
  if (session.step === "year") {
    if (!numericInput || choice < 0 || choice >= (session.years || []).length) { await send(`⚠️ *Invalid input.*\n\nPlease reply with a number between *1* and *${(session.years || []).length}*.\n\n_Type *hi* to start over._`); return; }
    session.year = session.years[choice];
    const types = getUnique(papers, "type", { level: session.level, ...(session.sublevel ? { sublevel: session.sublevel } : {}), subject: session.subject, year: session.year });
    session.types = types; session.step = "type";
    const sl = session.sublevel ? ` (${session.sublevel})` : "";
    await send(buildMenu(`${session.subject}${sl} — ${session.year}`, "📄", types, `📲 _Reply with a number_\n💡 _Type *0* to start over_`)); return;
  }
  if (session.step === "type") {
    if (!numericInput || choice < 0 || choice >= (session.types || []).length) { await send(`⚠️ *Invalid input.*\n\nPlease reply with a number between *1* and *${(session.types || []).length}*.\n\n_Type *hi* to start over._`); return; }
    session.type = session.types[choice];
    const norm = (v) => String(v ?? "").trim().toLowerCase();
    const paper = papers.find(p => norm(p.level) === norm(session.level) && norm(p.sublevel) === norm(session.sublevel) && norm(p.subject) === norm(session.subject) && norm(p.year) === norm(session.year) && norm(p.type) === norm(session.type));
    console.log(`🔎 Paper lookup: level="${norm(session.level)}" sublevel="${norm(session.sublevel)}" subject="${norm(session.subject)}" year="${norm(session.year)}" type="${norm(session.type)}" → ${paper ? "✅" : "❌"}`);
    if (!paper || !paper.fileId || paper.fileId.trim() === "" || paper.fileId === "PASTE_GOOGLE_DRIVE_FILE_ID_HERE") {
      resetSession(chatId); await send(`${DIV}\n😔 *NOT AVAILABLE YET*\n${DIV}\n\nThat paper hasn't been uploaded yet.\n\n_Type *hi* to search for another paper._`); return;
    }
    await send(`${DIV}\n⏳ *FETCHING YOUR PAPER...*\n${DIV}\n\n_Please wait a moment_ 🔄`);
    try {
      const pdfBuffer = await fetchDriveFile(paper.fileId);
      const sl        = session.sublevel ? `_${session.sublevel}` : "";
      const fileName  = `${session.subject}${sl}_${session.year}_${session.type}.pdf`.replace(/\s+/g, "_");
      await send(buildConfirmation(session));
      const media = new MessageMedia("application/pdf", pdfBuffer.toString("base64"), fileName);
      await client.sendMessage(chatId, media, { sendMediaAsDocument: true });
      console.log(`📄 PDF sent to +${number}: ${fileName}`);
    } catch (err) {
      console.error("PDF error:", err.message);
      await send(`${DIV}\n⚠️ *FETCH FAILED*\n${DIV}\n\nCould not download the PDF. Please try again.\n\n_Type *hi* to restart._`);
    }
    resetSession(chatId); return;
  }

  await send(`👋 Type *hi* to start using Sidemann Smart Agent!`);
}

// ─── Go to subject selection ──────────────────────────────────────────────────
async function goToSubject(session, papers, send) {
  const subjects = getUnique(papers, "subject", { level: session.level, ...(session.sublevel ? { sublevel: session.sublevel } : {}) });
  if (subjects.length === 0) {
    const sl = session.sublevel ? ` — ${session.sublevel}` : "";
    await send(`${DIV}\n😔 *NO PAPERS AVAILABLE*\n${DIV}\n\nNo papers found for *${session.level}${sl}* yet.\n\n_Type *hi* to go back._`);
    return;
  }
  session.subjects = subjects; session.step = "subject";
  const sl   = session.sublevel ? ` — ${session.sublevel}` : "";
  const icon = session.level === "Polytechnic" ? "🎓" : "📖";
  const label = session.level === "Polytechnic" ? "Choose a Course" : "Choose a Subject";
  await send(buildMenu(`${session.level}${sl} — ${label}`, icon, subjects));
}

// ─── Express QR Web Server (for Render) ──────────────────────────────────────
const app  = express();
const PORT = process.env.PORT || 3001;
let currentQR = null;
let isReady   = false;

app.get("/", (req, res) => {
  if (isReady) {
    res.send(`<html><body style="font-family:sans-serif;text-align:center;padding:40px;background:#111;color:#0f0"><h1>✅ Sidemann Smart Agent</h1><p style="color:#aaa">Bot is connected and running.</p><p style="color:#555;font-size:12px">Last ping: ${new Date().toISOString()}</p></body></html>`);
  } else if (currentQR) {
    res.send(`<html><body style="font-family:sans-serif;text-align:center;padding:40px;background:#111;color:#fff"><h1>📱 Scan QR Code</h1><p style="color:#aaa">Open WhatsApp → Three dots → Linked Devices → Link a Device</p><img src="/qr.png" style="width:300px;height:300px;border:4px solid #0f0;border-radius:8px"/><p style="color:#555;font-size:12px">Auto-refreshes every 20 seconds</p><script>setTimeout(()=>location.reload(),20000)</script></body></html>`);
  } else {
    res.send(`<html><body style="font-family:sans-serif;text-align:center;padding:40px;background:#111;color:#fff"><h1>⏳ Starting up...</h1><p style="color:#aaa">Please wait...</p><script>setTimeout(()=>location.reload(),5000)</script></body></html>`);
  }
});
app.get("/qr.png", async (req, res) => {
  if (!currentQR) return res.status(404).send("No QR yet");
  try { const buf = await qrcodeLib.toBuffer(currentQR, { width: 300, margin: 2 }); res.setHeader("Content-Type", "image/png"); res.send(buf); }
  catch (e) { res.status(500).send("QR error"); }
});
app.listen(PORT, () => { console.log(`🌐 Web server on port ${PORT}`); });

// ─── WhatsApp Client ──────────────────────────────────────────────────────────
const client = new Client({
  authStrategy: new LocalAuth({ dataPath: "./auth_info" }),
  puppeteer: {
    headless: true,
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox","--disable-setuid-sandbox","--disable-dev-shm-usage","--disable-gpu","--no-first-run","--disable-extensions","--single-process"],
  },
  webVersionCache: {
    type: "remote",
    remotePath: "https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.3000.1015901307-alpha.html",
  },
});

client.on("qr", (qr) => {
  currentQR = qr; isReady = false;
  console.log("\n📱 QR ready — open your Render URL to scan\n");
  qrcode.generate(qr, { small: true });
});
client.on("ready", () => {
  isReady = true; currentQR = null;
  console.log("✅ Sidemann Smart Agent connected and ready!");
  console.log(`🔐 Admin password: ${ADMIN_PASSWORD}`);
});
client.on("auth_failure", (msg) => { console.error("❌ Auth failure:", msg); isReady = false; currentQR = null; });
client.on("disconnected", (reason) => { console.log("❌ Disconnected:", reason); isReady = false; currentQR = null; setTimeout(() => client.initialize(), 5000); });
client.on("message", async (msg) => { await handleMessage(client, msg).catch(e => console.error("Handler error:", e.message)); });

client.initialize();