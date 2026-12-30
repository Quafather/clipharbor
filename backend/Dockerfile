FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* && useradd --create-home --uid 10001 clipharbor
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./backend/
ENV CLIP_DATA=/home/clipharbor/data
USER clipharbor
EXPOSE 8765
CMD ["python","-m","uvicorn","backend.app:app","--host","0.0.0.0","--port","8765","--no-access-log","--no-proxy-headers"]
