# Pearline: one small program, no packages. Runs without root and without write access except /data.
FROM node:24-alpine
WORKDIR /app
COPY package.json build.json* ./
COPY src ./src
COPY public ./public
COPY listen ./listen
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production NODE_NO_WARNINGS=1 PORT=8080 BIND=0.0.0.0 DATA_DIR=/data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/main.mjs"]
