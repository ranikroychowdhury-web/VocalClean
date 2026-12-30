# VocalClean

**AI-Powered Vocal Isolation & Studio Narration Web App**

VocalClean is a browser-based audio cleanup and vocal enhancement studio built to turn raw phone or laptop recordings into clean, studio-ready narration. Powered by **RNNoise WebAssembly (WASM)** neural noise suppression and a tailored broadcast mastering chain, it reduces steady fan hum, AC hiss, room echo, and background noise directly in the browser—with no server uploads required.

**Live App:** https://vocalclean-omega.vercel.app  
**Repository:** https://github.com/ranikroychowdhury-web/VocalClean

---

## Key Features

* **RNNoise AI Neural Denoising (48 kHz WASM):** Runs a neural noise-suppression model locally in your browser to separate the main voice from steady background hum, hiss, and room noise—even during active speech.
* **Studio Narration (Zero Noise) Preset:** Pre-selected defaults ready on first load so anyone can clean audio immediately without manual tweaking:
  * **High-Pass / Low-Cut Filter:** `80 Hz` (12 dB/oct) sub-rumble removal before AI processing
  * **Gentle Soft Noise Gate:** `-48 dB` threshold (`3:1` ratio, `8 ms` attack / `35 ms` hold / `90 ms` release) for quiet pauses without cutting off word endings
  * **De-Echo & De-Reverb:** Pre-set at `40%` to tighten boxy room reflections
  * **Parametric EQ & Dynamics:** Warmth (`+1 dB` at `200 Hz`), presence (`+1.5 dB` at `3 kHz`), gentle compression (`2.5:1`), and `-14 LUFS` loudness normalization (`-1.0 dBTP` true-peak limiter)
* **Studio Vocal Enhancer:** Optional second-stage polish to bring raw narration forward with clearer presence and balanced volume.
* **Live A/B Comparison:** Switch instantly between **Original** and **Reduced** playback while listening to check clarity in real time.
* **Accessible by Design:** Built with screen-reader ARIA labels, `aria-live="polite"` status announcements, and full keyboard navigation.
* **Privacy-First Processing:** All audio processing happens locally inside your browser using Web Audio API, Web Workers, and WebAssembly—your recordings never leave your device.

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause audio |
| `A` | Toggle **Original** vs. **Reduced** (A/B compare) |
| `C` | Start cleaning audio |
| `D` | Download processed audio |
| `G` | Toggle Effects Rack / guide |
| `Escape` | Close active dialog or menu |

---

## Tech Stack

* **Frontend:** HTML5, CSS3, JavaScript (ES Modules)
* **Audio Engine:** Web Audio API, Web Workers, RNNoise WebAssembly (`WASM`)
* **Deployment & Hosting:** Vercel (`vercel.com`) & GitHub

---

## Contact

Created and maintained by **Ranik Roy Chowdhury**  
*Freelance Web & App Developer | Digital Branding & UI Design*

* **Email:** ranikroychowdhury7@gmail.com
* **Phone / WhatsApp:** +91 9749500717
* **GitHub:** https://github.com/ranikroychowdhury-web
* **Live Demo:** https://vocalclean-omega.vercel.app
