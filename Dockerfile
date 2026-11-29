FROM node:22-slim

# Dépendances système requises pour compiler better-sqlite3 si nécessaire
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci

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

# Démarrage avec tsx pour exécuter server.ts directement en production
CMD ["npx", "tsx", "server.ts"]
