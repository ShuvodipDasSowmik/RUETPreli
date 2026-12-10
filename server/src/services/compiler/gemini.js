// Minimal Gemini REST client (generateContent, JSON output).
const config = require('../../config');

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Sends one prompt and returns the model's text answer.
 * @param {{ model: string, system: string, user: string, timeoutMs: number }} request
 */
const generateJson = async ({ model, system, user, timeoutMs }) => {
  if (!config.geminiApiKey) throw new Error('GEMINI_API_KEY is not set');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API_BASE}/${model}:generateContent`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiApiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      }),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(`Gemini ${response.status}: ${payload.error?.message || 'request failed'}`);
    }
    const parts = payload.candidates?.[0]?.content?.parts || [];
    const text = parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    if (!text) throw new Error('Gemini returned no text');
    return text;
  } finally {
    clearTimeout(timer);
  }
};

module.exports = { generateJson };
