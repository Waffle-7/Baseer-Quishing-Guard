# Baseer (بصير) — Multi-Stage QR Phishing (Quishing) Detection Platform

**Baseer** is an end-to-end cybersecurity analysis platform and IEEE-documented research system designed to detect and mitigate **QR-code phishing (Quishing)** attacks. Developed at the **Department of Cybersecurity, Umm Al-Qura University** (2026), the platform decodes QR payloads and evaluates destination URLs across parallelized static, dynamic, contextual, and AI-driven inspection stages.

---

### 🔍 Architecture & Four-Stage Detection Pipeline
1. **Input & Dual-Engine Decoding:** Supports live browser camera scanning, image uploads, and manual URL entry using `html5-qrcode` and `jsQR`.
2. **Redirect Chain Resolution:** Traverses multi-hop HTTP redirects (`301`/`302`) to uncover obscured final landing destinations.
3. **Parallel Security & Contextual Inspection:**
   - **Multi-Engine Reputation (VirusTotal v3):** Aggregates threat intelligence across 90+ security engines.
   - **Geo-IP & Context Mismatch Detection:** Compares hosting server geolocation and TLD patterns against expected regional profiles (e.g., Saudi Arabia) to flag local brand impersonation.
   - **Headless Browser Sandboxing (Playwright):** Safely renders target pages in an isolated environment to capture page metadata and visual snapshots without exposing the user's device.
4. **Deterministic Risk Aggregation & Arabic LLM Explanation:** Classifies links into discrete risk tiers (*Safe*, *Warning*, *Danger*) and generates accessible Arabic threat explanations for non-technical users.

---

### 📊 Experimental Evaluation & Resilience
Evaluated against a balanced benchmark dataset of legitimate and confirmed phishing URLs, Baseer achieved:
- **Overall Accuracy:** `92.59%`
- **Precision (Macro):** `92.86%`
- **Recall (Macro):** `93.33%`
- **F1-Score (Macro):** `92.58%`
- **Fail-Safe Fault Tolerance:** Validated via fault-injection testing (API rate limits and missing credentials), ensuring graceful degradation with partial telemetry instead of service crashes.

---

### 📄 Research Paper & Documentation
- **IEEE Research Paper:** [`Baseer_IEEE_Paper.pdf`](./Baseer_IEEE_Paper.pdf) — Full literature review, methodology, empirical evaluation, and architecture.
- **Technical & Exhibition Report:** [`Baseer_Technical_Report.pdf`](./Baseer_Technical_Report.pdf) — System UI walkthrough, live university showcase, and awareness campaign artifacts.

---

### 🧰 Tech Stack & Repository Structure
- **Frontend:** React 18, Vite, Tailwind CSS, Lucide Icons, `html5-qrcode`, `jsQR`
- **Backend & Proxy:** Python (FastAPI, Uvicorn, Pydantic), Node.js (Express Security Proxy)
- **Security & AI:** Playwright, VirusTotal v3 API, GeoIP, LLM Semantic Layer

```text
├── backend/                     # FastAPI core application, async scanners, and schemas
├── server/                      # Express API proxy protecting credentials
├── src/                         # React frontend components and Arabic RTL dashboard
├── Baseer_IEEE_Paper.pdf        # Full IEEE research paper
├── Baseer_Technical_Report.pdf  # Technical & exhibition report
├── serve_api.py                 # FastAPI launcher script
├── requirements.txt             # Python dependencies
└── package.json                 # Frontend & concurrent dev configuration
