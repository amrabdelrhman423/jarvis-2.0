import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

export const VOICE_PRESETS = {
  auto: 'auto',
  shakir: 'ar-EG-ShakirNeural',
  salma: 'ar-EG-SalmaNeural',
  hamed: 'ar-SA-HamedNeural',
  andrew: 'en-US-AndrewMultilingualNeural',
  ryan: 'en-GB-RyanNeural',
};

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const MAX_CACHE_ENTRIES = 24;
const ttsCache = new Map();

export function cleanSpeechText(text, maxChars = 600) {
  const cleaned = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[#*_~>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trim()}…`;
}

export function pickNeuralVoice({ text = '', voicePreset = 'auto', language = 'auto' } = {}) {
  const preset = String(voicePreset || 'auto').toLowerCase().trim();
  if (preset === 'system') return null;
  if (preset !== 'auto' && VOICE_PRESETS[preset]) {
    return VOICE_PRESETS[preset];
  }
  const lang = String(language || 'auto').toLowerCase().trim();
  const isArabic = lang === 'ar' || (lang !== 'en' && ARABIC_RE.test(String(text || '')));
  return isArabic ? VOICE_PRESETS.shakir : VOICE_PRESETS.ryan;
}

function getCached(key) {
  if (!ttsCache.has(key)) return null;
  const val = ttsCache.get(key);
  // Refresh LRU order
  ttsCache.delete(key);
  ttsCache.set(key, val);
  return val;
}

function setCached(key, audio) {
  if (ttsCache.has(key)) ttsCache.delete(key);
  ttsCache.set(key, audio);
  while (ttsCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = ttsCache.keys().next().value;
    ttsCache.delete(oldestKey);
  }
}

export async function synthesizeNeuralSpeech({
  text,
  voicePreset = 'auto',
  language = 'auto',
  timeoutMs = 10000,
} = {}) {
  const clean = cleanSpeechText(text);
  if (!clean) {
    throw new Error('Missing text for speech synthesis');
  }

  const voice = pickNeuralVoice({ text: clean, voicePreset, language });
  if (!voice) {
    throw new Error('Neural voice disabled (system preset selected)');
  }

  const cacheKey = `${voice}|${clean}`;
  const cachedAudio = getCached(cacheKey);
  if (cachedAudio) {
    return { audio: cachedAudio, contentType: 'audio/mpeg', voice, cached: true };
  }

  const tts = new MsEdgeTTS();
  let timer = null;
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(clean);
    const chunks = [];

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (err) reject(err);
        else resolve();
      };

      timer = setTimeout(() => done(new Error(`Neural TTS timeout after ${timeoutMs}ms`)), timeoutMs);
      audioStream.on('data', (chunk) => chunks.push(chunk));
      audioStream.on('end', () => done());
      audioStream.on('close', () => done());
      audioStream.on('error', (err) => done(err));
    });

    const audio = Buffer.concat(chunks);
    if (!audio.length) {
      throw new Error('Neural TTS returned empty audio');
    }
    setCached(cacheKey, audio);
    return { audio, contentType: 'audio/mpeg', voice, cached: false };
  } finally {
    if (timer) clearTimeout(timer);
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}
