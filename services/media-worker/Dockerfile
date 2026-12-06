# OpenPinna media worker: playback copies, thumbnails, waveforms, document text (with OCR for scanned
# pages), redaction rendering and English/French transcription. Build from the repository root:
#   docker build -f services/media-worker/Dockerfile -t openpinna-media-worker .
# Build arguments:
#   WHISPER_VERSION       whisper.cpp release tag to build (recorded with every transcript)
#   WHISPER_MODEL         model to bundle; large-v3-turbo-q5_0 handles English and French well on CPU
#   WHISPER_MODEL_SHA256  optional: the build fails unless the downloaded model has this SHA-256

FROM debian:trixie-slim AS whisper
ARG WHISPER_VERSION=1.8.3
ARG WHISPER_MODEL=large-v3-turbo-q5_0
ARG WHISPER_MODEL_SHA256=
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN curl -fsSL "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${WHISPER_VERSION}.tar.gz" | tar xz --strip-components=1
# Portable build (no -march=native), static, only the command-line tool.
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF \
 && cmake --build build -j"$(nproc)" --target whisper-cli \
 && install -m 0755 build/bin/whisper-cli /usr/local/bin/whisper-cli
RUN mkdir -p /models \
 && curl -fsSL -o "/models/ggml-${WHISPER_MODEL}.bin" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${WHISPER_MODEL}.bin" \
 && sha256sum "/models/ggml-${WHISPER_MODEL}.bin" \
 && if [ -n "$WHISPER_MODEL_SHA256" ]; then echo "${WHISPER_MODEL_SHA256}  /models/ggml-${WHISPER_MODEL}.bin" | sha256sum -c -; fi

FROM node:22-trixie-slim
ARG WHISPER_VERSION=1.8.3
ARG WHISPER_MODEL=large-v3-turbo-q5_0
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-fra \
 && rm -rf /var/lib/apt/lists/*
COPY --from=whisper /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=whisper /models /models
WORKDIR /app
ENV NODE_ENV=production \
    WHISPER_VERSION=${WHISPER_VERSION} \
    WHISPER_MODEL=/models/ggml-${WHISPER_MODEL}.bin \
    WHISPER_MODEL_NAME=${WHISPER_MODEL}
COPY services/media-worker/package.json services/media-worker/package-lock.json ./services/media-worker/
RUN cd services/media-worker && npm ci --omit=dev && npm cache clean --force
COPY tests/ts-resolve.mjs tests/ts-resolve-hooks.mjs ./tests/
COPY shared/custody.ts ./shared/
COPY shared/media ./shared/media
COPY services/media-worker/src ./services/media-worker/src
USER node
CMD ["node", "--experimental-strip-types", "--import", "./tests/ts-resolve.mjs", "services/media-worker/src/main.ts"]
