# Biometric Kiosk Engine & UI Performance Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform the Electronic Biometric Kiosk (`ElectronicKioskView`) and AI Vision Engine (`faceApiHelper`, `modelBufferLoader`) into a high-performance, 60 FPS, lag-free system with instant sub-second AI engine startup and 0ms UI touch response.

**Architecture:** 
1. Isolate the 1-second global timer tick into an autonomous memoized micro-clock component (`KioskDigitalClock`) to eradicate the 3,357-line root re-render cascade.
2. Implement Adaptive Multi-Tier Face Presence Gating (relaxed 1,000ms idle poll when no face is present; dynamic 350ms burst only when a face is detected) with main-thread yielding.
3. Pre-allocate static singleton canvas buffers to eliminate Chromium garbage collection thrashing and memory allocations.
4. Replace the 8-step sequential fallback waterfall with an Instant Local Fast-Path WASM & Model Resolver backed by IndexedDB and in-memory descriptor caching.

**Tech Stack:** React 18, WebAssembly (ONNX Runtime Web 1.20+, MediaPipe Vision Tasks 1.0.1, ArcFace MobileFaceNet 512D), Canvas 2D API with `willReadFrequently`, IndexedDB, Web Workers / Micro-tasks.

## Global Constraints
- Preserve 100% calculation rigor across all HR and Payroll engines (41/41 test suite).
- Preserve 100% parity across all 4 screens for all 31 pharmacy employees.
- Zero black windows or terminal flashes for desktop users.
- Support both Dedicated Branch Kiosks and General Kiosk URLs without breaking employee assignments.

## Review Focus
1. **Camera Feed Stability:** Switching cameras or changing green-kiosk energy saver mode must not leak MediaStream tracks or crash WebAssembly contexts.
2. **Keypad & Touch Responsiveness:** Keypad clicks and PIN inputs must have <16ms response latency even while the camera is actively streaming.
3. **Face Descriptor Lookup Offline:** When offline or on unstable network, face verification must resolve from local in-memory/IndexedDB cache without blocking on `apiFetchFaces`.
4. **Anti-Bounce & Audio Rate Limiting:** Rapid consecutive recognitions must not trigger overlapping `speechSynthesis` or chime sound distortion.
5. **Cold-Start Offline Resilience:** System must load the AI engine and reach `ready` state in <500ms when cached locally, without internet connectivity.

---

### Task 1: Isolate 1-Second Global Clock & Eradicate Root Component Re-Render Churn

**Files:**
- Create: `src/components/kiosk/KioskDigitalClock.jsx`
- Modify: `src/components/kiosk/ElectronicKioskView.jsx:52,460-463,2205-2225`

**Steps:**
- [ ] Create `KioskDigitalClock.jsx` as a pure, memoized (`React.memo`) component that encapsulates its own internal 1-second calibrated interval and renders the digital time and hijri/gregorian date.
- [ ] In `ElectronicKioskView.jsx`, remove root `const [now, setNow] = useState(...)` and its corresponding `useEffect(setInterval(...), 1000)`.
- [ ] Replace lines 2205–2225 in `ElectronicKioskView.jsx` with `<KioskDigitalClock />`.
- [ ] Ensure any remaining usages of `now` in action handlers (`handleConfirmAction`, etc.) use `getCalibratedNow().calibratedEpoch` directly at the moment of the action rather than reading from a high-frequency reactive state.
- [ ] Verify that `ElectronicKioskView` does NOT re-render on the second tick when idle.

---

### Task 2: Implement Pre-Allocated Canvas Singletons & Zero-GC Memory Architecture

**Files:**
- Modify: `src/utils/faceApiHelper.js:18-20,260-275,280-350`
- Modify: `src/utils/lowLightEnhancer.js:27-40,80-105`

**Steps:**
- [ ] Pre-allocate static reusable offscreen canvases at the module level in `faceApiHelper.js`:
  - `reusableCheckCanvas` (64x64) for lighting evaluation.
  - `reusableAlignCanvas` (112x112) for affine face alignment.
  - `reusableEnhancedCanvas` (112x112) for low-light CLAHE processing.
  - Pre-bind 2D contexts with `{ willReadFrequently: true }`.
- [ ] Remove all `document.createElement('canvas')` calls inside the high-frequency `getFaceEmbedding` and `evaluateLighting` loops.
- [ ] Re-use the allocated typed float buffer `Float32Array(1 * 3 * 112 * 112)` as a module-level reusable buffer to eliminate 37KB array allocations on every evaluated frame.
- [ ] Run test to ensure memory allocations during continuous face evaluation stay flat with 0 GC spikes.

---

### Task 3: Adaptive Face Presence Gating & Main-Thread Yielding in Zero-Touch Loop

**Files:**
- Modify: `src/components/kiosk/ElectronicKioskView.jsx:597-650`
- Modify: `src/utils/faceApiHelper.js:240-270`

**Steps:**
- [ ] Refactor the autonomous face recognition loop from a fixed 450ms `setInterval` into an adaptive dynamic scheduler:
  - **Tier 1 (Idle / No Face):** Check presence every 1000ms. If `results.faceLandmarks.length === 0`, exit immediately without running face alignment or ONNX neural network inference.
  - **Tier 2 (Face Detected):** Switch to active evaluation mode (every 350ms) to extract embeddings and perform comparison.
  - **Tier 3 (Post-Punch Cooldown):** Once an action is recorded or anti-bounce is active, throttle loop to 2500ms until the employee leaves the camera frame.
- [ ] Insert a micro-yield step (`await new Promise(r => setTimeout(r, 0))` or `requestAnimationFrame`) before heavy ONNX tensor runs to allow pending touch and click events to execute with 0ms latency.
- [ ] Optimize the enrolled faces loop (`enrolledFaceDescriptorsRef.current`) to skip linear comparison if face detection confidence is below threshold.

---

### Task 4: Instant Fast-Path WebAssembly & Model Resolver

**Files:**
- Modify: `src/utils/faceApiHelper.js:90-175`
- Modify: `src/utils/modelBufferLoader.js:170-220`

**Steps:**
- [ ] In `faceApiHelper.js`, prioritize the local `/mediapipe-wasm` endpoint directly as the primary resolver:
  - Test `/mediapipe-wasm` first; only fall back to CDN if local files are completely unavailable.
  - Eliminate redundant iterations across 4 identical local path variants (`local_base`, `root`, `relative`).
  - Cache the created `FilesetResolver` promise so it is never recreated across component mounts.
- [ ] In `modelBufferLoader.js`, enhance `fetchModelBufferWithCache`:
  - When loading from IndexedDB / CacheStorage, resolve immediately without waiting on network probes.
  - Add request timeout of 5 seconds (instead of 30 seconds) for candidate URLs, preventing browser hangs during initial setup.
- [ ] Pre-compile ONNX WebAssembly session with optimal memory flags for single-threaded environments (`executionProviders: ['wasm']`).

---

### Task 5: In-Memory Descriptor Sharing & Overlay Fast-Path

**Files:**
- Modify: `src/components/attendance/FaceVerificationOverlay.jsx:230-245`
- Modify: `src/utils/faceStorage.js:35-50`

**Steps:**
- [ ] In `FaceVerificationOverlay.jsx`, check if `employee.face_descriptor` is provided; if not, check an in-memory runtime cache `getInMemoryFaceDescriptor(employee.id)` before falling back to `apiFetchFaces`.
- [ ] In `ElectronicKioskView.jsx`, pass the cached face descriptor directly when opening `FaceVerificationOverlay` so it starts matching instantly (0ms delay) without network requests.
- [ ] In `FaceVerificationOverlay.jsx`, optimize the burst loop (from 3 heavy consecutive frames to 1 smart high-confidence frame with adaptive retry) to reduce modal startup delay.

---

### Task 6: Rigorous Verification, Parity Audit, Build & Production Deployment

**Files:**
- Run: `scripts/test_calculation_engines_rigor.mjs`
- Run: `scripts/verify_all_screens_complete.mjs`
- Run: `npm run build`
- Run: `graphify update .`
- Deploy: `scripts/deploy_frontend.cjs` to production VPS (`169.58.214.20`)
- Update: `GEMINI.md` changelog

**Steps:**
- [ ] Execute calculation rigor suite: must achieve 41/41 PASSED.
- [ ] Execute 4-screen parity suite: must achieve 31/31 EMPLOYEES 100% PARITY.
- [ ] Execute production Vite build: verify bundle size, zero warnings/errors.
- [ ] Deploy updated assets to production VPS and reload Nginx.
- [ ] Verify live kiosk endpoint responsiveness on production (`https://169-58-214-20.sslip.io/kiosk`).
- [ ] Document all optimizations in `GEMINI.md`.
