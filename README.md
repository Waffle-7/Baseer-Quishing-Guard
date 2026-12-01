# Baseer (بصير) — Multi-Stage QR Phishing (Quishing) Detection System

**Baseer** is an end-to-end cybersecurity analysis platform designed to detect and mitigate **QR-code phishing (Quishing)** attacks. Developed as part of the *Cybersecurity Trends (SEC 4111)* course and showcased at the College of Computing exhibition at **Umm Al-Qura University**, the platform inspects embedded QR payloads through multi-layered static, dynamic, and AI-driven verification pipelines.

---

### 🔍 Key Capabilities & Detection Pipeline
- **Dual-Engine QR Decoding:** Supports live camera scanning and image upload decoding via `html5-qrcode` and `jsQR` to extract obfuscated URLs and payloads safely before user redirection.
- **Multi-Stage Threat Analysis:**
  1. **Threat Intelligence Reputation:** Queries **VirusTotal** APIs to evaluate domain reputation, malicious flags, and historical threat telemetry.
  2. **Dynamic Sandbox & Redirection Tracing:** Uses **Playwright** headless browser automation to resolve shortened URLs, trace multi-hop redirects, and capture safe visual previews without exposing the end user's device.
  3. **AI-Powered Semantic & Phishing Heuristics:** Leverages **Groq AI** to analyze landing page structure, social engineering cues, and brand impersonation indicators.
- **Localized Security UX:** Features an Arabic-first (`RTL`) interface built for accessible user awareness alongside detailed technical scan breakdowns (`/security-scans`).

---

### 🧰 Tech Stack
- **Frontend:** React 18, Vite, Tailwind CSS, Lucide Icons, `html5-qrcode`, `jsQR`
- **Backend & Orchestration:** Python (FastAPI, Uvicorn), Node.js (Express API bridge)
- **Security & AI Integrations:** Playwright, VirusTotal API, Groq AI

---

### 📁 Repository Structure
```text
├── backend/              # FastAPI core application, scanners, and threat intel integrations
├── server/               # Express API middleware and proxy handlers
├── src/                  # React frontend components, QR scanner UI, and scan report views
├── index.html            # Application entry point (Arabic RTL layout)
├── serve_api.py          # FastAPI server launcher script
├── requirements.txt      # Python backend dependencies
├── package.json          # Frontend & concurrent dev environment configuration
└── vite.config.js        # Vite bundler and API proxy setup
