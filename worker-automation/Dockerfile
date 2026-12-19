FROM python:3.11-slim
WORKDIR /app
RUN apt-get update && apt-get install -y curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && python3 -m playwright install --with-deps chromium
COPY crawl4ai_worker.py browser_worker.py ./
EXPOSE 8090
CMD ["uvicorn", "crawl4ai_worker:app", "--host", "0.0.0.0", "--port", "8090"]
