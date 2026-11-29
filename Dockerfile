FROM node:22-slim

# Dépendances système : compilation better-sqlite3 + OCR local CPU (Tesseract FR/DE) + rendu PDF (Poppler)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    poppler-utils tesseract-ocr tesseract-ocr-fra tesseract-ocr-deu \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .

# Compiler le frontend Vite (dist/)
RUN npm run build

# Répertoire persistant pour la base SQLite (empreintes anti-doublons & plan MCH2)
RUN mkdir -p /app/data
VOLUME ["/app/data"]

ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/boursier.db

EXPOSE 3000

# Démarrage direct via le binaire local tsx (aucun accès réseau au démarrage)
CMD ["./node_modules/.bin/tsx", "server.ts"]
