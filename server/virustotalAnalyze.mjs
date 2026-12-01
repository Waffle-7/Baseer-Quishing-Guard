const VT_API = 'https://www.virustotal.com/api/v3';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sumEngineStats(stats) {
  if (!stats || typeof stats !== 'object') return 0;
  let n = 0;
  for (const v of Object.values(stats)) {
    if (typeof v === 'number' && Number.isFinite(v)) n += v;
  }
  return n;
}

function vtGuiUrlLink(url) {
  try {
    const id = Buffer.from(url, 'utf8').toString('base64url');
    return `https://www.virustotal.com/gui/url/${id}`;
  } catch {
    return 'https://www.virustotal.com/gui/home/url';
  }
}

async function vtFetchJson(path, apiKey, options = {}) {
  const res = await fetch(`${VT_API}${path}`, {
    ...options,
    headers: {
      'x-apikey': apiKey,
      accept: 'application/json',
      ...options.headers,
    },
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const msg =
      json?.error?.message ||
      json?.message ||
      (typeof json?.error === 'string' ? json.error : null) ||
      text ||
      `VirusTotal HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return json;
}

/**
 * Submit URL to VirusTotal, poll until analysis completes, return engine stats.
 */
export async function analyzeUrlWithVirusTotal(url, apiKey) {
  const submitBody = new URLSearchParams();
  submitBody.set('url', url);

  const submit = await fetch(`${VT_API}/urls`, {
    method: 'POST',
    headers: {
      'x-apikey': apiKey,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: submitBody.toString(),
  });

  const submitText = await submit.text();
  let submitJson;
  try {
    submitJson = submitText ? JSON.parse(submitText) : {};
  } catch {
    submitJson = {};
  }

  if (!submit.ok) {
    const msg =
      submitJson?.error?.message ||
      submitJson?.message ||
      submitText ||
      `VirusTotal submit failed (${submit.status})`;
    const err = new Error(msg);
    err.status = submit.status;
    throw err;
  }

  const analysisId = submitJson?.data?.id;
  if (!analysisId) {
    throw new Error('استجابة VirusTotal لا تحتوي على معرف تحليل.');
  }

  const maxAttempts = 50;
  const intervalMs = 1500;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const report = await vtFetchJson(`/analyses/${analysisId}`, apiKey);
    const attrs = report?.data?.attributes;
    const status = attrs?.status;

    if (status === 'completed') {
      const stats = attrs?.stats || {};
      const malicious = typeof stats.malicious === 'number' ? stats.malicious : 0;
      const suspicious = typeof stats.suspicious === 'number' ? stats.suspicious : 0;
      const harmless = typeof stats.harmless === 'number' ? stats.harmless : 0;
      const undetected = typeof stats.undetected === 'number' ? stats.undetected : 0;
      const timeout = typeof stats.timeout === 'number' ? stats.timeout : 0;
      const totalEngines = sumEngineStats(stats);

      let host = url;
      try {
        host = new URL(url).hostname;
      } catch {
        /* keep string */
      }

      return {
        url,
        hostname: host,
        malicious,
        suspicious,
        harmless,
        undetected,
        timeout,
        totalEngines,
        permalink: vtGuiUrlLink(url),
      };
    }

    if (status === 'failed') {
      throw new Error('فشل تحليل الرابط في VirusTotal.');
    }

    await sleep(intervalMs);
  }

  throw new Error('انتهت مهلة انتظار تقرير VirusTotal. حاول مرة أخرى لاحقاً.');
}
