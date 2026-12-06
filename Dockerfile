FROM node:lts-bookworm-slim

# System packages, in one layer that only changes when this list does:
# headless Chromium for Puppeteer, and Python for the ingredient parser.
RUN apt-get update && apt-get install -y \
    chromium \
    libnss3 \
    libx11-xcb1 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    libxshmfence1 \
    fonts-liberation \
    python3 \
    python3-venv \
    python3-pip \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

# Let Puppeteer know to use system Chromium and skip its own download
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_DOWNLOAD=true

# Entrypoint runs prisma migrate deploy (RUN_MIGRATIONS=true) before the server.
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Unprivileged user. Everything below runs as it, so files are created with the
# right owner and no `chown -R` layer has to copy the app and node_modules again.
RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /app /opt/venv \
    && chown appuser:appuser /app /opt/venv
USER appuser
WORKDIR /app

# Python deps: rebuilt only when requirements.txt changes.
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
COPY --chown=appuser:appuser python/requirements.txt ./python/requirements.txt
RUN --mount=type=cache,target=/home/appuser/.cache/pip,uid=10001,gid=10001 \
    pip install --upgrade pip setuptools wheel \
    && pip install -r python/requirements.txt

# Node deps: rebuilt only when the lockfile changes. Dev dependencies are kept
# (tsc for the build below, the prisma CLI for the entrypoint's migrations).
COPY --chown=appuser:appuser package.json package-lock.json ./
RUN --mount=type=cache,target=/home/appuser/.npm,uid=10001,gid=10001 \
    npm ci

# Generate the Prisma client with the full query engine (direct Postgres, not
# Accelerate). Use the project's pinned prisma (npx) so the CLI version matches
# @prisma/client — a mismatched global prisma fails to resolve engine files.
COPY --chown=appuser:appuser prisma ./prisma
RUN npx prisma generate

# App code last: a code change only reruns the steps from here.
COPY --chown=appuser:appuser . .
RUN chmod +x python/parser.py python/scraper.py \
    && npm run build

# Set after the build so npm ci still installs devDependencies above.
ENV NODE_ENV=production
ENV PORT=8080

# Chromium launches with --no-sandbox.
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/src/server.js"]
