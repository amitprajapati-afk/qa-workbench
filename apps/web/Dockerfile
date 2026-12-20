FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
ARG NEXT_PUBLIC_AGENT_HTTP=http://localhost:4000
ARG NEXT_PUBLIC_AGENT_WS=ws://localhost:4000/ws
ENV NEXT_PUBLIC_AGENT_HTTP=$NEXT_PUBLIC_AGENT_HTTP NEXT_PUBLIC_AGENT_WS=$NEXT_PUBLIC_AGENT_WS
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
EXPOSE 3000
CMD ["node", "server.js"]
