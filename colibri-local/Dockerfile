FROM ubuntu:24.04

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    git \
    libgomp1 \
    python3 \
    python3-pip \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt
RUN git clone --depth 1 https://github.com/JustVugg/colibri.git /opt/colibri

WORKDIR /opt/colibri/c
RUN ./setup.sh || true

ENV COLIBRI_MODEL_DIR=/models
ENV COLIBRI_KV_SLOTS=4
ENV COLIBRI_HOST=0.0.0.0
ENV COLIBRI_PORT=8000

EXPOSE 8000

# Starts Colibri's OpenAI-compatible HTTP server (`coli serve`).
# Mount /models with pre-downloaded weights (see README.md).
CMD ["sh", "-c", "./coli serve --host ${COLIBRI_HOST} --port ${COLIBRI_PORT} --kv-slots ${COLIBRI_KV_SLOTS} --dir ${COLIBRI_MODEL_DIR}"]
