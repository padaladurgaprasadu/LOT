# Colibri Local Inference Backend (Optional)

Integrates [JustVugg/colibri](https://github.com/JustVugg/colibri) into LOT AI as an optional offline / air-gapped LLM backend.

## Modes (`INFERENCE_BACKEND` in `.env`)

- `nim` (default): Uses NVIDIA NIM multi-key pools (best for public SaaS / fast cloud responses).
- `colibri`: Routes 100% of completions to your local `coli serve` endpoint (zero API cost, offline/private).
- `hybrid`: Tries Colibri first, and transparently falls back to NVIDIA NIM if Colibri is offline or times out.

## Option A: Run Colibri on Your Host Machine (Fastest for GPU / NVMe)

```bash
git clone https://github.com/JustVugg/colibri.git
cd colibri
./start-here.sh   # or START-HERE.bat on Windows
```

Then set in LOT AI `.env`:

```env
INFERENCE_BACKEND=hybrid
COLIBRI_BASE_URL=http://host.docker.internal:8000/v1
COLIBRI_TIMEOUT_SECS=120
```

## Option B: Run via Docker Compose Profile

```bash
docker compose --profile local-ai up -d --build
```
