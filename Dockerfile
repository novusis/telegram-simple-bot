# Python 3.14 on Debian 13 (trixie). The minor tag gets Python and Debian security fixes on every rebuild
# (deploy_backend.sh rebuilds the image on each deploy).
FROM python:3.14-slim-trixie

ENV CONFIG=prod \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Dependencies first, so code changes reuse the cached layer. certbot is pinned in requirements.txt.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8080 8443
VOLUME ["/app/web/certs", "/app/web/webroot"]

CMD ["python", "./bot_main.py"]
