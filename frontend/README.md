# Study & CTF Engine — Frontend

Lightweight Vite + React + TypeScript + Tailwind CSS frontend for the locally hosted study & CTF exam engine.

## Prerequisites

- Node.js 20+ (and npm)
- FastAPI backend running at `http://127.0.0.1:8000` (from `C:\study_engine\backend\`):
  ```powershell
  C:\study_engine\backend\venv\Scripts\uvicorn.exe main:app --host 127.0.0.1 --port 8000 --reload
  ```

## Development

```powershell
cd C:\study_engine\frontend
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies all `/api` requests to `http://127.0.0.1:8000`.

## Production Build

```powershell
cd C:\study_engine\frontend
npm run build
```

This type-checks with `tsc --noEmit` and outputs static assets into `C:\study_engine\frontend\dist\`, ready to be mounted and served directly from FastAPI on a single `http://127.0.0.1:8000` port.
