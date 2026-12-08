FROM python:3.12-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core fontconfig \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
ENV APP_ENV=production STORAGE=r2 AI_PROVIDER=gemini
USER nobody
CMD ["sh", "-c", "uvicorn app.main:create_app --factory --host 0.0.0.0 --port ${PORT:-8080}"]
