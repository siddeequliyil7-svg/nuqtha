import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'node:fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json());

const PORT = Number(process.env.PORT) || 3000;

// Initialize Gemini API client
const apiKey = process.env.GEMINI_API_KEY || '';
const ai = new GoogleGenAI({ apiKey });

// Generic Express handler for /api/* endpoints mapped to api/*.js
app.all('/api/:route', async (req, res) => {
  try {
    const routeName = req.params.route;
    const apiPath = path.join(__dirname, 'api', `${routeName}.js`);
    if (fs.existsSync(apiPath)) {
      const mod = await import(`./api/${routeName}.js`);
      const handler = mod.default || mod;
      if (typeof handler === 'function') {
        return await handler(req, res);
      }
    }
    return res.status(404).json({ error: `API route /api/${routeName} not found` });
  } catch (err: any) {
    console.error(`API Route Error [/api/${req.params.route}]:`, err);
    return res.status(500).json({ error: err.message || 'Internal API Error' });
  }
});

// API Endpoint for AI Reflection / Answers / Tafseer
app.post('/api/ai/generate', async (req, res) => {
  try {
    const { prompt, systemInstruction } = req.body;
    if (!prompt) {
      return res.status(400).json({ error: 'Prompt is required' });
    }

    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
    }

    // Using gemini-3.8-flash as recommended standard model
    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: prompt,
      config: {
        systemInstruction: systemInstruction || 'You are Nuqtha AI, a knowledgeable, compassionate, and wise Islamic studies and Arabic language assistant. Provide accurate, respectful, and spiritually uplifting guidance.',
        temperature: 0.7,
      }
    });

    res.json({ text: response.text });
  } catch (error: any) {
    console.error('Gemini API Error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate AI response' });
  }
});

// Setup Vite dev server or static serve
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nuqtha server running on http://localhost:${PORT}`);
  });
}

startServer();
