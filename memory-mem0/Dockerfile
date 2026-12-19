FROM python:3.11-slim
WORKDIR /app
ENV MEM0_TELEMETRY=false
RUN apt-get update && apt-get install -y curl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY mem0_service.py ./
EXPOSE 8095
CMD ["uvicorn", "mem0_service:app", "--host", "0.0.0.0", "--port", "8095"]
