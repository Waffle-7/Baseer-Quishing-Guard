import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { analyzeUrlWithVirusTotal } from './virustotalAnalyze.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '..', '.env');
dotenv.config({ path: envPath });

const PORT = Number(process.env.VT_PROXY_PORT || 8787);

const app = express();
app.use(cors({ origin: true }));
app.use(express.json({ limit: '32kb' }));

app.post('/api/vt-analyze', async (req, res) => {
  const apiKey = process.env.VIRUSTOTAL_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error:
        'VIRUSTOTAL_API_KEY is not set. Add it to .env in the project root and restart the API server.',
    });
  }

  const raw = req.body?.url;
  if (typeof raw !== 'string' || !raw.trim()) {
    return res.status(400).json({ error: 'Body must include a non-empty "url" string.' });
  }

  let href;
  try {
    href = new URL(raw.trim()).href;
  } catch {
    return res.status(400).json({ error: 'Invalid URL.' });
  }

  if (href.startsWith('http:') === false && href.startsWith('https:') === false) {
    return res.status(400).json({ error: 'Only http(s) URLs are supported.' });
  }

  try {
    const data = await analyzeUrlWithVirusTotal(href, apiKey);
    res.json(data);
  } catch (e) {
    const status = e?.status >= 400 && e?.status < 600 ? e.status : 502;
    const msg = e?.message || String(e);
    res.status(status).json({ error: msg });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`VirusTotal proxy listening on http://127.0.0.1:${PORT}`);
});
