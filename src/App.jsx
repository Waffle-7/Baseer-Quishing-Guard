import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Html5Qrcode } from 'html5-qrcode';

function isCameraPermissionDenied(err) {
  const name = err && typeof err === 'object' ? err.name : '';
  const msg = String((err && err.message) || err || '').toLowerCase();
  return (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    /permission|denied|not allowed|blocked|disallowed|user denied/i.test(msg)
  );
}

function isCameraNotFoundError(err) {
  const name = err && typeof err === 'object' ? err.name : '';
  return name === 'NotFoundError' || name === 'DevicesNotFoundError';
}

function cameraErrorMessage(err) {
  if (isCameraPermissionDenied(err)) {
    return 'يرجى تفعيل إذن الكاميرا من إعدادات المتصفح';
  }
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') {
    return err.message;
  }
  return String(err);
}

const CAMERA_START_TIMEOUT_MS = 5000;

const MSG_CAMERA_START_TIMEOUT =
  'عذراً، تعذر بدء بث الكاميرا. يرجى استخدام خاصية رفع الصور';

const MSG_NO_REAL_CAMERA = 'لم يتم العثور على كاميرا على هذا الجهاز';

/**
 * Virtual / driver placeholders: generic labels like "Camera 1" with no stable device id,
 * or all-empty labels with weak ids (common when no real hardware is available).
 */
function looksLikeUnusableVirtualCameraList(cameras) {
  if (!cameras?.length) return true;

  const allLabelsEmpty = cameras.every((c) => !(c.label || '').trim());
  if (allLabelsEmpty) {
    const allWeakIds = cameras.every((c) => (c.id || '').trim().length < 8);
    if (allWeakIds) return true;
  }

  return cameras.every((c) => {
    const label = (c.label || '').trim();
    const id = (c.id || '').trim();
    const genericLabel =
      !label ||
      /^(camera|webcam|integrated\s*camera|virtual|كاميرا)(\s*\d+)?$/i.test(label);
    const missingStableId = id.length < 10;
    return genericLabel && missingStableId;
  });
}

import {
  ShieldCheck,
  ShieldAlert,
  Scan,
  Camera,
  AlertTriangle,
  Info,
  Lock,
  Search,
  Upload,
  Link2,
  ExternalLink,
} from 'lucide-react';

const QR_FILE_READER_ID = 'qr-file-reader';

function isPlausibleHostname(hostname) {
  if (!hostname || hostname.length < 3) return false;
  const h = hostname.toLowerCase();
  if (h === 'localhost') return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(h)) return true;
  return h.includes('.');
}

/**
 * Normalize QR payload into an http(s) URL. Accepts full URLs, protocol-relative //,
 * www.example.com, example.com/path, etc., and prepends https:// when missing.
 */
function extractUrlFromQr(text) {
  let raw = String(text).trim().replace(/^URL:/i, '').trim();
  raw = raw.replace(/[\u200c\u200f\u202a-\u202e]/g, '').trim();
  if (!raw) return null;

  if (raw.startsWith('//')) {
    raw = `https:${raw}`;
  }

  if (/^https?:\/\//i.test(raw)) {
    try {
      return new URL(raw).href;
    } catch {
      return null;
    }
  }

  const withoutLeadingSlashes = raw.replace(/^\/+/, '');
  const candidate = `https://${withoutLeadingSlashes}`;

  try {
    const u = new URL(candidate);
    if (!isPlausibleHostname(u.hostname)) return null;
    return u.href;
  } catch {
    return null;
  }
}

function logQrDecodeError(phase, err) {
  if (err instanceof Error) {
    console.error('[QR decode]', phase, {
      message: err.message,
      name: err.name,
      stack: err.stack,
    });
  } else {
    console.error('[QR decode]', phase, err);
  }
}

function fitDimensionsToMaxSide(w, h, maxSide) {
  const m = Math.max(w, h);
  if (m <= maxSide || m < 1) return { w: Math.max(1, w), h: Math.max(1, h) };
  const r = maxSide / m;
  return { w: Math.max(1, Math.round(w * r)), h: Math.max(1, Math.round(h * r)) };
}

async function loadImageDrawable(file) {
  try {
    const bmp = await createImageBitmap(file);
    return { kind: 'bitmap', src: bmp, w: bmp.width, h: bmp.height };
  } catch {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ kind: 'img', src: img, w: img.naturalWidth, h: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Failed to load image'));
      };
      img.src = url;
    });
  }
}

function releaseDrawable(draw) {
  if (draw.kind === 'bitmap') draw.src.close?.();
}

function drawToCanvas(draw, ctx, dx, dy, dw, dh) {
  if (dw != null && dh != null) {
    ctx.drawImage(draw.src, dx, dy, dw, dh);
  } else {
    ctx.drawImage(draw.src, dx, dy);
  }
}

/** Rotate file by 90, 180, or 270 degrees clockwise (0° returns the same file). */
async function rotateImageFileDegrees(file, degrees) {
  if (degrees === 0) return file;
  if (![90, 180, 270].includes(degrees)) {
    throw new Error(`Unsupported rotation: ${degrees}`);
  }
  const draw = await loadImageDrawable(file);
  const w = draw.w;
  const h = draw.h;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (degrees === 90 || degrees === 270) {
    canvas.width = h;
    canvas.height = w;
  } else {
    canvas.width = w;
    canvas.height = h;
  }
  const rad = (degrees * Math.PI) / 180;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  drawToCanvas(draw, ctx, -w / 2, -h / 2);
  releaseDrawable(draw);

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
  });
  return new File([blob], `qr-rot-${degrees}.png`, { type: 'image/png' });
}

function tryJsQRImageData(imageData) {
  try {
    const a = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'dontInvert',
    });
    if (a?.data) return a.data;
    const b = jsQR(imageData.data, imageData.width, imageData.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (b?.data) return b.data;
  } catch (e) {
    logQrDecodeError('jsQR(tryJsQRImageData)', e);
  }
  return null;
}

function invertImageDataCopy(imageData) {
  const d = new Uint8ClampedArray(imageData.data);
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 255 - d[i];
    d[i + 1] = 255 - d[i + 1];
    d[i + 2] = 255 - d[i + 2];
  }
  return new ImageData(d, imageData.width, imageData.height);
}

async function tryBarcodeDetectorFromFile(file) {
  if (typeof BarcodeDetector === 'undefined') return null;
  try {
    const detector = new BarcodeDetector({ formats: ['qr_code'] });
    const bmp = await createImageBitmap(file);
    try {
      const codes = await detector.detect(bmp);
      if (codes?.length) {
        const c = codes[0];
        const text = c.rawValue ?? c.data ?? null;
        if (text) return String(text);
      }
    } finally {
      bmp.close?.();
    }
  } catch (e) {
    logQrDecodeError('BarcodeDetector', e);
  }
  return null;
}

/**
 * jsQR over rotations and scales; optional inverted pass (deep scan).
 */
async function runJsQRPipeline(file, { maxSide, scaleFactors, tryInvert, tag }) {
  const rotations = [0, 90, 180, 270];
  for (const deg of rotations) {
    const variant = deg === 0 ? file : await rotateImageFileDegrees(file, deg);
    const draw = await loadImageDrawable(variant);
    try {
      const w0 = draw.w;
      const h0 = draw.h;
      const fitted = fitDimensionsToMaxSide(w0, h0, maxSide);
      for (const scaleExtra of scaleFactors) {
        const cw = Math.min(8192, Math.max(1, Math.round(fitted.w * scaleExtra)));
        const ch = Math.min(8192, Math.max(1, Math.round(fitted.h * scaleExtra)));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (scaleExtra !== 1) {
          ctx.imageSmoothingEnabled = false;
        }
        drawToCanvas(draw, ctx, 0, 0, cw, ch);
        const imageData = ctx.getImageData(0, 0, cw, ch);
        let text = tryJsQRImageData(imageData);
        if (text) {
          console.info(`[QR decode] ${tag}: jsQR ok (${deg}°, scale ${scaleExtra})`);
          return text;
        }
        if (tryInvert) {
          text = tryJsQRImageData(invertImageDataCopy(imageData));
          if (text) {
            console.info(`[QR decode] ${tag}: jsQR ok inverted (${deg}°, scale ${scaleExtra})`);
            return text;
          }
        }
      }
    } finally {
      releaseDrawable(draw);
    }
  }
  return null;
}

async function tryHtml5ScanFileOnce(file, elementId) {
  const html5 = new Html5Qrcode(elementId);
  try {
    const res = await html5.scanFileV2(file, false);
    return res.decodedText;
  } catch (e) {
    logQrDecodeError('html5-qrcode(scanFileV2)', e);
    throw e;
  } finally {
    try {
      html5.clear();
    } catch {
      /* ignore */
    }
  }
}

/** Primary: BarcodeDetector → jsQR (rotations + scales) → one html5-qrcode attempt. */
async function scanQrFromImageFilePrimary(file, elementId) {
  let text = await tryBarcodeDetectorFromFile(file);
  if (text) {
    console.info('[QR decode] primary: BarcodeDetector ok');
    return text;
  }

  text = await runJsQRPipeline(file, {
    maxSide: 2048,
    scaleFactors: [1, 2],
    tryInvert: false,
    tag: 'primary',
  });
  if (text) return text;

  return tryHtml5ScanFileOnce(file, elementId);
}

/**
 * Deep scan: no upstream filters — raw-ish canvas, extra scales, inversion, larger cap.
 */
async function deepScanQrFromImageFile(file) {
  console.info('[QR decode] Deep scan start');
  let text = await tryBarcodeDetectorFromFile(file);
  if (text) {
    console.info('[QR decode] deep: BarcodeDetector ok');
    return text;
  }

  text = await runJsQRPipeline(file, {
    maxSide: 4096,
    scaleFactors: [1, 1.5, 2, 3],
    tryInvert: true,
    tag: 'deep',
  });
  if (text) return text;

  try {
    return await tryHtml5ScanFileOnce(file, QR_FILE_READER_ID);
  } catch (e) {
    logQrDecodeError('deep(html5 fallback)', e);
    throw e;
  }
}

/** Expected hosting region (ISO 3166-1 alpha-2). Override in `.env`: VITE_EXPECTED_REGION=SA */
const EXPECTED_REGION = import.meta.env.VITE_EXPECTED_REGION || 'SA';

function formatApiError(data) {
  const d = data?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) {
    return d
      .map((x) => (typeof x?.msg === 'string' ? x.msg : JSON.stringify(x)))
      .join('؛ ');
  }
  return data?.error || '';
}

async function fetchBaseerScan(url, source = 'camera') {
  const res = await fetch('/api/v1/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      expected_region: EXPECTED_REGION,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(formatApiError(data) || res.statusText || 'فشل فحص الرابط');
  }
  return buildResultFromScan(data, source);
}

function buildResultFromScan(scan, source = 'camera') {
  const stats = scan.virustotal?.stats;
  const malicious = typeof stats?.malicious === 'number' ? stats.malicious : 0;
  const suspicious = typeof stats?.suspicious === 'number' ? stats.suspicious : 0;
  const harmless = typeof stats?.harmless === 'number' ? stats.harmless : 0;
  const undetected = typeof stats?.undetected === 'number' ? stats.undetected : 0;
  const totalEngines =
    typeof stats?.total_engines === 'number' ? stats.total_engines : 0;

  const mismatch = Boolean(scan.context_mismatch?.flagged);
  let status;
  if (malicious >= 4) status = 'danger';
  else if (malicious >= 1 || mismatch || suspicious >= 4) status = 'warning';
  else if (malicious >= 1 || suspicious >= 1) status = 'warning';
  else status = 'safe';

  const sourceLine =
    source === 'manual'
      ? 'تم إدخال الرابط يدوياً.'
      : source === 'file'
        ? 'الرابط مُستخرج من صورة الرمز.'
        : 'الرابط مقروء من الكاميرا.';

  const vtStatsLine = `VirusTotal: ${malicious} ضارّ / ${totalEngines} محركاً.`;
  const finalUrl = scan.final_url || scan.original_url;
  const hops = Array.isArray(scan.redirect_hops) ? scan.redirect_hops.length : 0;
  const geo = scan.geo || {};
  const geoLine = geo.country_code
    ? `الاستضافة: ${geo.country || ''} (${geo.country_code}) — IP: ${geo.ip || '—'}`
    : geo.lookup_error || 'الموقع الجغرافي للخادم غير متاح.';

  const llmText = scan.llm?.text_ar?.trim() || null;

  let title;
  if (status === 'safe') {
    title = 'الرابط يبدو آمناً نسبياً';
  } else if (status === 'warning') {
    title =
      mismatch && malicious === 0
        ? 'تنبيه: احتمال عدم تطابق السياق'
        : 'تنبيه: خطر محتمل';
  } else {
    title = 'تحذير: تصنيف ضار من عدة محركات';
  }

  const technicalBlurb = `${geoLine} · التحويلات: ${hops} · ${vtStatsLine}`;

  let details = llmText;
  if (!details) {
    details = `${sourceLine} ${technicalBlurb}`;
    if (mismatch && scan.context_mismatch?.reasons?.length) {
      details += ` ملاحظات السياق: ${scan.context_mismatch.reasons.join(' ')}`;
    }
  }

  let score;
  if (status === 'safe') {
    score =
      totalEngines > 0
        ? Math.max(85, Math.min(100, Math.round(100 - (suspicious / totalEngines) * 15)))
        : mismatch
          ? 75
          : 92;
  } else if (status === 'warning') {
    score = Math.max(45, Math.min(84, Math.round(82 - malicious * 10 - (mismatch ? 12 : 0))));
  } else {
    score = Math.max(0, Math.min(50, Math.round(50 - malicious * 3)));
  }

  const riskLevel =
    status === 'safe' ? 'منخفض' : status === 'warning' ? 'منخفض–متوسط' : 'مرتفع';

  return {
    status,
    url: scan.original_url,
    finalUrl: finalUrl !== scan.original_url ? finalUrl : null,
    title,
    details,
    llmText,
    malicious,
    suspicious,
    totalEngines,
    harmless,
    undetected,
    permalink: scan.virustotal?.permalink,
    riskLevel,
    score,
    source,
    scanId: scan.scan_id,
    contextMismatch: mismatch,
    contextReasons: scan.context_mismatch?.reasons || [],
    geoLine,
    redirectCount: hops,
    technicalBlurb,
    pageTitle: scan.playwright?.page_title,
    screenshotFilename: scan.playwright?.screenshot_filename || null,
    warnings: scan.warnings || [],
    vtStatus: scan.virustotal?.status,
  };
}

const App = () => {
  const [scanning, setScanning] = useState(false);
  const [scanSession, setScanSession] = useState(0);
  const [result, setResult] = useState(null);
  const [scanError, setScanError] = useState(null);
  const [manualUrl, setManualUrl] = useState('');
  const [manualError, setManualError] = useState(null);
  const [fileProcessing, setFileProcessing] = useState(false);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState(null);
  const [guideToUploadSection, setGuideToUploadSection] = useState(false);
  const [vtAnalyzing, setVtAnalyzing] = useState(false);
  const scannerRef = useRef(null);
  const fileInputRef = useRef(null);
  const uploadSectionRef = useRef(null);
  const lastUploadedQrFileRef = useRef(null);
  const activeRef = useRef(true);
  const readerElementId = scanSession > 0 ? `qr-reader-${scanSession}` : '';

  const stopScanner = async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (!instance) return;
    try {
      await instance.stop();
      instance.clear();
    } catch {
      /* camera already stopped */
    }
  };

  useEffect(() => {
    if (!scanning || !readerElementId) return;

    activeRef.current = true;
    setScanError(null);

    const elementId = readerElementId;

    const run = async () => {
      try {
        let cameras;
        try {
          cameras = await Html5Qrcode.getCameras();
        } catch (camErr) {
          console.error('[camera] getCameras failed', camErr);
          if (activeRef.current) {
            setScanError(cameraErrorMessage(camErr));
            setGuideToUploadSection(true);
            setScanning(false);
          }
          return;
        }

        if (!cameras || cameras.length === 0) {
          console.warn('[camera] getCameras returned no devices');
          if (activeRef.current) {
            setScanError(MSG_NO_REAL_CAMERA);
            setGuideToUploadSection(true);
            setScanning(false);
          }
          return;
        }

        if (looksLikeUnusableVirtualCameraList(cameras)) {
          console.warn('[camera] device list looks like no real camera', cameras);
          if (activeRef.current) {
            setScanError(MSG_NO_REAL_CAMERA);
            setGuideToUploadSection(true);
            setScanning(false);
          }
          return;
        }

        console.info('[camera] devices:', cameras.length, cameras.map((c) => c.label || c.id));

        const html5 = new Html5Qrcode(elementId);
        scannerRef.current = html5;

        const onSuccess = async (decodedText) => {
          if (!activeRef.current) return;
          const url = extractUrlFromQr(decodedText);
          if (!url) return;
          activeRef.current = false;
          await stopScanner();
          setScanning(false);
          setScanError(null);
          setVtAnalyzing(true);
          try {
            const r = await fetchBaseerScan(url, 'camera');
            setResult(r);
          } catch (e) {
            setScanError(e?.message || String(e));
          } finally {
            setVtAnalyzing(false);
          }
        };

        const config = {
          fps: 10,
          disableFlip: false,
        };

        const preferred =
          cameras.find((c) => /back|rear|environment|خلف|wide/i.test(c.label || '')) ||
          cameras[cameras.length - 1] ||
          cameras[0];

        const timeoutErr = Object.assign(new Error('CAMERA_START_TIMEOUT'), {
          code: 'CAMERA_START_TIMEOUT',
        });

        const startSequence = async () => {
          try {
            await html5.start({ deviceId: { exact: preferred.id } }, config, onSuccess, () => {});
          } catch (startErr) {
            console.warn('[camera] start(deviceId) failed, trying facingMode fallbacks', startErr);
            if (isCameraPermissionDenied(startErr)) {
              throw startErr;
            }
            try {
              await html5.start({ facingMode: 'environment' }, config, onSuccess, () => {});
            } catch {
              await html5.start({ facingMode: 'user' }, config, onSuccess, () => {});
            }
          }
        };

        let startTimeoutId;
        const timeoutPromise = new Promise((_, reject) => {
          startTimeoutId = window.setTimeout(() => reject(timeoutErr), CAMERA_START_TIMEOUT_MS);
        });

        try {
          await Promise.race([startSequence(), timeoutPromise]);
        } catch (raceErr) {
          if (raceErr && raceErr.code === 'CAMERA_START_TIMEOUT') {
            console.error('[camera] start() timed out after', CAMERA_START_TIMEOUT_MS, 'ms');
            await stopScanner();
            if (activeRef.current) {
              setScanError(MSG_CAMERA_START_TIMEOUT);
              setGuideToUploadSection(true);
              setScanning(false);
            }
            return;
          }
          throw raceErr;
        } finally {
          if (startTimeoutId != null) {
            window.clearTimeout(startTimeoutId);
          }
        }
      } catch (e) {
        console.error('[camera] scanner error', e);
        if (activeRef.current) {
          if (isCameraPermissionDenied(e)) {
            setScanError('يرجى تفعيل إذن الكاميرا من إعدادات المتصفح');
            setGuideToUploadSection(true);
          } else if (isCameraNotFoundError(e)) {
            setScanError(MSG_NO_REAL_CAMERA);
            setGuideToUploadSection(true);
          } else {
            setScanError(cameraErrorMessage(e));
            setGuideToUploadSection(true);
          }
          setScanning(false);
        }
        await stopScanner();
      }
    };

    run();

    return () => {
      activeRef.current = false;
      void stopScanner();
    };
  }, [scanning, readerElementId]);

  useEffect(() => {
    return () => {
      if (uploadPreviewUrl) {
        URL.revokeObjectURL(uploadPreviewUrl);
      }
    };
  }, [uploadPreviewUrl]);

  useEffect(() => {
    if (!guideToUploadSection) return;
    const t = window.setTimeout(() => {
      uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
    return () => clearTimeout(t);
  }, [guideToUploadSection]);

  const handleStartScan = () => {
    setScanError(null);
    setResult(null);
    setGuideToUploadSection(false);
    setScanSession((s) => s + 1);
    setScanning(true);
  };

  const handleCancelScan = async () => {
    activeRef.current = false;
    await stopScanner();
    setScanning(false);
  };

  const handleManualCheck = async (e) => {
    e.preventDefault();
    setScanError(null);
    setManualError(null);
    const url = extractUrlFromQr(manualUrl);
    if (!url) {
      setManualError('أدخل رابطاً صالحاً (مثال: https://example.com)');
      return;
    }
    setVtAnalyzing(true);
    try {
      const r = await fetchBaseerScan(url, 'manual');
      setResult(r);
    } catch (err) {
      setScanError(err?.message || String(err));
    } finally {
      setVtAnalyzing(false);
    }
  };

  const handleQrImageChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setScanError(null);
    setManualError(null);
    setFileProcessing(true);
    lastUploadedQrFileRef.current = file;

    setUploadPreviewUrl(URL.createObjectURL(file));

    try {
      const decodedText = await scanQrFromImageFilePrimary(file, QR_FILE_READER_ID);
      const url = extractUrlFromQr(decodedText);
      if (!url) {
        const preview =
          decodedText.length > 160 ? `${decodedText.slice(0, 160)}…` : decodedText;
        console.info('[QR decode] primary: decoded non-URL payload', decodedText);
        setScanError(
          `تم قراءة الرمز لكن المحتوى ليس رابطاً للفحص التلقائي. انقر الصورة أدناه لفحص عميق، أو انسخ الرابط يدوياً: ${preview}`
        );
        return;
      }
      setVtAnalyzing(true);
      try {
        const r = await fetchBaseerScan(url, 'file');
        setResult(r);
      } catch (vtErr) {
        logQrDecodeError('VirusTotal(after primary QR)', vtErr);
        setScanError(vtErr?.message || String(vtErr));
      } finally {
        setVtAnalyzing(false);
      }
    } catch (err) {
      logQrDecodeError('upload(primary QR pipeline)', err);
      const msg =
        typeof err === 'string'
          ? err
          : err && typeof err === 'object' && 'message' in err
            ? String(err.message)
            : String(err);
      setScanError(
        /parse|find|decode|no qr|not found|empty|multiformat/i.test(msg)
          ? 'تعذّر قراءة رمز QR من الصورة. انقر معاينة الصورة أدناه لتجربة «فحص عميق»، أو جرّب صورة أوضح.'
          : msg
      );
    } finally {
      setFileProcessing(false);
    }
  };

  const handleDeepScan = async () => {
    const file = lastUploadedQrFileRef.current;
    if (!file) return;
    setScanError(null);
    setManualError(null);
    setFileProcessing(true);
    console.info('[QR decode] User triggered Deep scan');
    try {
      const decodedText = await deepScanQrFromImageFile(file);
      const url = extractUrlFromQr(decodedText);
      if (!url) {
        const preview =
          decodedText.length > 160 ? `${decodedText.slice(0, 160)}…` : decodedText;
        console.info('[QR decode] deep: non-URL payload', decodedText);
        setScanError(`فحص عميق: تمت القراءة لكن المحتوى ليس رابطاً: ${preview}`);
        return;
      }
      setVtAnalyzing(true);
      try {
        const r = await fetchBaseerScan(url, 'file');
        setResult(r);
      } catch (vtErr) {
        logQrDecodeError('VirusTotal(after deep QR)', vtErr);
        setScanError(vtErr?.message || String(vtErr));
      } finally {
        setVtAnalyzing(false);
      }
    } catch (err) {
      logQrDecodeError('deep scan pipeline', err);
      const msg =
        typeof err === 'string'
          ? err
          : err && typeof err === 'object' && 'message' in err
            ? String(err.message)
            : String(err);
      setScanError(
        /parse|find|decode|no qr|not found|empty|multiformat/i.test(msg)
          ? 'فشل الفحص العميق أيضاً. جرّب لصق الرابط يدوياً إن كان معروفاً.'
          : msg
      );
    } finally {
      setFileProcessing(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-emerald-500/30"
      dir="rtl"
    >
      {/* مطلوب لـ html5-qrcode.scanFile — يجب أن يكون موجوداً في DOM */}
      <div
        id={QR_FILE_READER_ID}
        className="fixed pointer-events-none left-0 top-0 w-0 h-0 overflow-hidden opacity-0"
        aria-hidden="true"
      />

      <nav className="border-b border-slate-800 bg-slate-900/50 backdrop-blur-md sticky top-0 z-50">
        <div className="w-full max-w-4xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center">
          <div className="flex items-center gap-2.5">
            <div className="bg-emerald-500 p-1.5 rounded-lg shrink-0">
              <ShieldCheck className="text-slate-950 w-6 h-6" aria-hidden />
            </div>
            <span className="text-xl font-bold tracking-tight bg-gradient-to-l from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
              بصير Baseer
            </span>
          </div>
        </div>
      </nav>

      <main className="w-full max-w-4xl mx-auto px-4 sm:px-6 py-4 md:py-5">
        <section className="text-center mb-5 md:mb-6">
          <h1 className="text-3xl md:text-4xl font-extrabold mb-2 md:mb-3 leading-tight">
            افحص قبل أن تفتح <br />
            <span className="text-emerald-400 underline decoration-emerald-500/30">
              احمِ بياناتك
            </span>
          </h1>
          <p className="text-slate-400 max-w-xl mx-auto text-sm md:text-base leading-snug md:leading-relaxed">
            محركنا الذكي يحلل الروابط المخفية داخل كود الـ QR ويكشف محاولات الاصطياد فوراً.
          </p>
        </section>

        {scanError && !scanning && !vtAnalyzing && (
          <div className="max-w-md mx-auto mb-4 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-200 text-right shadow-lg shadow-red-950/20">
            {scanError}
          </div>
        )}

        <div
          ref={uploadSectionRef}
          id="upload-qr-section"
          className={`max-w-md mx-auto mb-5 rounded-2xl border bg-slate-900/40 p-4 text-right space-y-3 transition-shadow duration-300 ${
            guideToUploadSection
              ? 'border-emerald-500/70 ring-2 ring-emerald-400/50 shadow-lg shadow-emerald-950/30'
              : 'border-slate-800'
          }`}
        >
          <h2 className="text-sm font-semibold text-slate-300 flex items-center gap-2 justify-end">
            <span>بدون كاميرا؟</span>
            <Upload className="w-4 h-4 text-emerald-400 shrink-0" />
          </h2>

          {guideToUploadSection && (
            <p className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200/95 text-right leading-relaxed">
              يمكنك المتابعة هنا: ارفع صورة تحتوي على رمز QR أو الصق الرابط يدوياً في الحقل أدناه.
            </p>
          )}

          <div>
            <label className="block text-xs text-slate-500 mb-2">رفع صورة تحتوي على رمز QR</label>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              disabled={fileProcessing || scanning || vtAnalyzing}
              onChange={(ev) => {
                setGuideToUploadSection(false);
                handleQrImageChange(ev);
              }}
            />
            <button
              type="button"
              disabled={fileProcessing || scanning || vtAnalyzing}
              onClick={() => {
                setGuideToUploadSection(false);
                fileInputRef.current?.click();
              }}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950/60 py-3 px-4 text-sm font-medium text-slate-200 hover:bg-slate-800 hover:border-slate-600 disabled:opacity-50 disabled:pointer-events-none transition-colors"
            >
              {fileProcessing || vtAnalyzing ? (
                <>
                  <span className="w-4 h-4 border-2 border-emerald-500/30 border-t-emerald-500 rounded-full animate-spin" />
                  {fileProcessing ? 'جاري قراءة الصورة…' : 'جاري تحليل VirusTotal…'}
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4 text-emerald-400" />
                  اختر صورة رمز QR
                </>
              )}
            </button>
            {uploadPreviewUrl && (
              <div className="mt-4 space-y-3 rounded-xl border border-slate-800/80 bg-slate-950/50 p-3">
                <p className="text-xs text-slate-500 text-right">معاينة الصورة المختارة — انقر للفحص العميق إذا فشل المسح التلقائي</p>
                <div className="flex flex-col items-center gap-3 sm:flex-row sm:justify-between sm:items-start">
                  <button
                    type="button"
                    onClick={handleDeepScan}
                    disabled={fileProcessing || vtAnalyzing}
                    className="w-full sm:w-auto order-2 sm:order-1 rounded-lg border border-amber-600/50 bg-amber-950/40 px-4 py-2 text-sm font-medium text-amber-200 hover:bg-amber-900/50 disabled:opacity-50 disabled:pointer-events-none transition-colors"
                  >
                    فحص عميق (بدون تصفية)
                  </button>
                  <button
                    type="button"
                    onClick={handleDeepScan}
                    disabled={fileProcessing || vtAnalyzing}
                    className="order-1 sm:order-2 rounded-lg border border-slate-600 p-1 focus:outline-none focus:ring-2 focus:ring-emerald-500/50 disabled:opacity-50"
                    aria-label="فحص عميق للصورة"
                  >
                    <img
                      src={uploadPreviewUrl}
                      alt="معاينة الصورة المرفوعة"
                      className="h-28 w-28 sm:h-32 sm:w-32 rounded-lg border border-slate-700 object-cover bg-slate-900"
                    />
                  </button>
                </div>
              </div>
            )}
          </div>

          <form onSubmit={handleManualCheck} className="space-y-2">
            <label htmlFor="manual-url" className="block text-xs text-slate-500">
              أو الصق رابطاً للفحص يدوياً
            </label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch sm:gap-2">
              <input
                id="manual-url"
                type="url"
                autoComplete="off"
                placeholder="https://…"
                value={manualUrl}
                onChange={(e) => {
                  setManualUrl(e.target.value);
                  setManualError(null);
                }}
                className="flex-1 min-w-0 rounded-xl border border-slate-700 bg-slate-950/80 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500/50"
              />
              <button
                type="submit"
                disabled={scanning || vtAnalyzing}
                className="shrink-0 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold py-2.5 px-5 text-sm disabled:opacity-50"
              >
                <Link2 className="w-4 h-4" />
                فحص
              </button>
            </div>
            {manualError && <p className="text-xs text-amber-400">{manualError}</p>}
          </form>
        </div>

        <div
          className={`relative max-w-md mx-auto mb-6 md:mb-7 group w-full ${
            result
              ? 'h-[min(85vh,700px)] max-h-[92vh] min-h-[380px] sm:min-h-[420px]'
              : 'aspect-square max-w-md'
          }`}
        >
          <div
            className={`absolute inset-0 rounded-3xl border-2 transition-all duration-500 ${
              scanning
                ? 'border-emerald-500 shadow-[0_0_30px_rgba(16,185,129,0.3)]'
                : 'border-slate-700'
            }`}
          />

          {!scanning && !result && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-5 text-center">
              <div
                className="w-20 h-20 bg-slate-900 rounded-2xl flex items-center justify-center mb-4 border border-slate-800 group-hover:scale-110 transition-transform cursor-pointer"
                onClick={handleStartScan}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') handleStartScan();
                }}
              >
                <Scan className="w-10 h-10 text-emerald-500" />
              </div>
              <button
                type="button"
                onClick={handleStartScan}
                className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold py-3 px-6 rounded-xl transition-all shadow-lg shadow-emerald-900/20 active:scale-95 flex items-center gap-2 text-sm sm:text-base"
              >
                <Camera className="w-5 h-5" />
                ابدأ المسح الآن
              </button>
            </div>
          )}

          {scanning && (
            <div className="absolute inset-0 flex flex-col overflow-hidden rounded-3xl bg-black">
              <div id={readerElementId} className="relative flex-1 min-h-0 w-full" />

              <div className="pointer-events-none absolute inset-0 flex flex-col">
                <div className="w-full h-1 bg-emerald-500 absolute animate-scan-line shadow-[0_0_15px_#10b981]" />
                <div className="flex-1 flex items-start justify-center pt-6">
                  <p className="text-emerald-500 font-mono text-sm drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                    وجّه الكاميرا نحو رمز QR…
                  </p>
                </div>
              </div>

              <div className="absolute bottom-3 left-0 right-0 flex justify-center pointer-events-auto">
                <button
                  type="button"
                  onClick={handleCancelScan}
                  className="text-xs bg-slate-800/90 px-4 py-2 rounded-lg text-slate-300 hover:bg-slate-700 border border-slate-600"
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}

          {result && (
            <div
              className={`absolute inset-0 rounded-3xl flex flex-col min-h-0 overflow-hidden p-4 sm:p-5 animate-in fade-in zoom-in duration-300 border-2 ${
                result.status === 'safe'
                  ? 'bg-emerald-500/10 border-emerald-500'
                  : result.status === 'warning'
                    ? 'bg-amber-500/10 border-amber-500'
                    : 'bg-red-500/10 border-red-500'
              }`}
            >
              {/* ثابت: أيقونة + إغلاق + عنوان + الرابط */}
              <div className="shrink-0 space-y-3">
                <div className="flex justify-between items-start gap-2">
                  <div
                    className={`p-2.5 sm:p-3 rounded-2xl shrink-0 ${
                      result.status === 'safe'
                        ? 'bg-emerald-500 text-slate-950'
                        : result.status === 'warning'
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-red-500 text-white'
                    }`}
                  >
                    {result.status === 'safe' ? (
                      <ShieldCheck className="w-5 h-5 sm:w-6 sm:h-6" />
                    ) : result.status === 'warning' ? (
                      <AlertTriangle className="w-5 h-5 sm:w-6 sm:h-6" />
                    ) : (
                      <ShieldAlert className="w-5 h-5 sm:w-6 sm:h-6" />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setResult(null)}
                    className="text-slate-400 hover:text-white p-1 rounded-lg text-lg leading-none shrink-0"
                    aria-label="إغلاق"
                  >
                    ✕
                  </button>
                </div>

                <h3
                  className={`text-lg sm:text-xl font-bold leading-snug ${
                    result.status === 'safe'
                      ? 'text-emerald-400'
                      : result.status === 'warning'
                        ? 'text-amber-400'
                        : 'text-red-400'
                  }`}
                >
                  {result.title}
                </h3>

                <div className="bg-slate-950/50 p-2.5 sm:p-3 rounded-lg border border-slate-800 break-all text-xs sm:text-sm font-mono text-slate-300">
                  {result.url}
                </div>
                {result.finalUrl && (
                  <p className="text-[11px] sm:text-xs text-cyan-400/90 break-all font-mono text-right leading-relaxed">
                    الوجهة بعد التحويلات: {result.finalUrl}
                  </p>
                )}
                {result.contextMismatch && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] sm:text-xs text-amber-100 text-right space-y-1">
                    <p className="font-bold text-amber-300">تنبيه عدم تطابق السياق</p>
                    {(result.contextReasons || []).map((r, i) => (
                      <p key={i}>{r}</p>
                    ))}
                  </div>
                )}
                {result.pageTitle && (
                  <p className="text-[11px] sm:text-xs text-slate-500 text-right">
                    عنوان الصفحة: <span className="text-slate-300">{result.pageTitle}</span>
                  </p>
                )}
              </div>

              {/* قابل للتمرير: التفسير، لقطات، تحذيرات، إحصائيات، رابط VT، الملخص */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain mt-3 pr-0.5 -mr-0.5 space-y-3 text-right [scrollbar-gutter:stable]">
                {result.llmText && (
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3 sm:p-4">
                    <p className="text-xs font-bold text-emerald-400 mb-2">تفسير بصير (ذكاء اصطناعي)</p>
                    <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">{result.llmText}</p>
                  </div>
                )}
                {result.screenshotFilename && (
                  <div className="rounded-lg overflow-hidden border border-slate-700 bg-slate-900">
                    <img
                      src={`/security-scans/${encodeURIComponent(result.screenshotFilename)}`}
                      alt="لقطة شاشة للصفحة المستهدفة"
                      className="w-full max-h-44 sm:max-h-52 object-cover object-top"
                    />
                  </div>
                )}
                {result.warnings?.length > 0 && (
                  <ul className="text-xs text-amber-200/95 list-disc pr-4 space-y-1.5 marker:text-amber-500">
                    {result.warnings.map((w, i) => (
                      <li key={i} className="leading-relaxed">
                        {w}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="grid grid-cols-2 gap-2 text-right text-sm">
                  <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5 sm:p-3">
                    <p className="text-slate-500 text-[10px] sm:text-xs mb-1">ضارّ (malicious)</p>
                    <p className="text-xl sm:text-2xl font-bold text-red-400 font-mono tabular-nums">
                      {result.malicious}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-950/70 border border-slate-800 p-2.5 sm:p-3">
                    <p className="text-slate-500 text-[10px] sm:text-xs mb-1">مشبوه (suspicious)</p>
                    <p className="text-xl sm:text-2xl font-bold text-amber-400 font-mono tabular-nums">
                      {result.suspicious}
                    </p>
                  </div>
                  <div className="col-span-2 rounded-lg bg-slate-950/70 border border-slate-800 p-2.5 sm:p-3">
                    <p className="text-slate-500 text-[10px] sm:text-xs mb-1">
                      إجمالي نتائج المحركات (مجمّع VirusTotal)
                    </p>
                    <p className="text-base sm:text-lg font-semibold text-slate-200 tabular-nums">
                      {result.totalEngines}
                    </p>
                  </div>
                </div>

                {result.permalink && (
                  <a
                    href={result.permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 text-xs sm:text-sm text-emerald-400 hover:text-emerald-300 hover:underline"
                  >
                    <ExternalLink className="w-4 h-4 shrink-0" />
                    فتح التقرير الكامل في VirusTotal
                  </a>
                )}

                {result.llmText ? (
                  <div className="rounded-lg border border-slate-700/60 bg-slate-950/50 p-3 text-right space-y-2.5">
                    <div className="flex items-center justify-end gap-2 text-blue-400/95">
                      <span className="text-xs font-semibold">ملخص تقني سريع</span>
                      <Info className="w-4 h-4 shrink-0" aria-hidden />
                    </div>
                    <div className="space-y-2 text-xs sm:text-sm border-t border-slate-800/60 pt-2.5">
                      <div>
                        <p className="text-[10px] sm:text-xs text-slate-500 mb-1">الاستضافة والموقع</p>
                        <p className="text-slate-300 leading-relaxed break-words">{result.geoLine}</p>
                      </div>
                      <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1 border-t border-slate-800/50">
                        <span className="text-slate-500 text-[10px] sm:text-xs">عدد التحويلات</span>
                        <span className="font-mono tabular-nums text-slate-200">{result.redirectCount}</span>
                      </div>
                    </div>
                    <p className="text-[10px] text-slate-600 leading-normal pt-1">
                      الأرقام التفصيلية لـ VirusTotal مذكورة في المربعات أعلاه.
                    </p>
                  </div>
                ) : (
                  <div className="flex items-start gap-3 pb-1">
                    <Info className="w-4 h-4 sm:w-5 sm:h-5 text-blue-400 mt-0.5 shrink-0" aria-hidden />
                    <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">{result.details}</p>
                  </div>
                )}
              </div>

              <div className="shrink-0 flex gap-3 pt-3 mt-2 border-t border-slate-800/80 bg-gradient-to-t from-slate-950/80 to-transparent">
                <button
                  type="button"
                  onClick={() => setResult(null)}
                  className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold py-3 px-4 rounded-xl transition-all text-sm sm:text-base"
                >
                  مسح جديد
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="w-full grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 lg:gap-4 text-right mt-2 mb-6 pb-2">
          <div className="min-w-0 flex flex-col p-4 sm:p-5 bg-slate-900/40 rounded-2xl border border-slate-800 shadow-sm">
            <Lock className="w-7 h-7 text-emerald-400 mb-2 shrink-0" />
            <h4 className="text-base font-bold mb-1">فك التشفير</h4>
            <p className="text-sm text-slate-400 leading-relaxed">نكشف الوجهة الحقيقية للروابط المختصرة.</p>
          </div>
          <div className="min-w-0 flex flex-col p-4 sm:p-5 bg-slate-900/40 rounded-2xl border border-slate-800 shadow-sm">
            <Search className="w-7 h-7 text-cyan-400 mb-2 shrink-0" />
            <h4 className="text-base font-bold mb-1">فحص النطاق</h4>
            <p className="text-sm text-slate-400 leading-relaxed">خوارزميات لكشف المواقع الانتحالية.</p>
          </div>
          <div className="min-w-0 flex flex-col p-4 sm:p-5 bg-slate-900/40 rounded-2xl border border-slate-800 shadow-sm sm:col-span-2 lg:col-span-1">
            <AlertTriangle className="w-7 h-7 text-red-400 mb-2 shrink-0" />
            <h4 className="text-base font-bold mb-1">تنبيهات فورية</h4>
            <p className="text-sm text-slate-400 leading-relaxed">تحذير مباشر قبل وقوع الاختراق.</p>
          </div>
        </div>
      </main>

      {vtAnalyzing && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/85 backdrop-blur-sm px-4">
          <div className="flex max-w-md flex-col items-center gap-4 rounded-2xl border border-emerald-500/30 bg-slate-900 px-8 py-10 text-center shadow-2xl">
            <div className="h-12 w-12 border-4 border-emerald-500/20 border-t-emerald-500 rounded-full animate-spin" />
            <p className="text-emerald-200 text-sm leading-relaxed">
              جاري تشغيل تحليل بصير الكامل (إلغاء إخفاء الرابط، VirusTotal، الموقع الجغرافي، المتصفح
              المخفي، ثم التفسير بالعربية)… قد يستغرق ذلك حتى دقيقة.
            </p>
          </div>
        </div>
      )}

      <style>{`
        @keyframes scan-line {
          0% { top: 0% }
          100% { top: 100% }
        }
        .animate-scan-line {
          animation: scan-line 2s linear infinite;
        }
      `}</style>
    </div>
  );
};

export default App;
