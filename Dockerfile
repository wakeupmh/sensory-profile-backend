# The deploy workflow overrides this with a copy in our own ECR: anonymous pulls
# from public.ecr.aws are rate limited per IP, and CI runners share theirs.
ARG LAMBDA_ADAPTER_IMAGE=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1
FROM ${LAMBDA_ADAPTER_IMAGE} AS lambda-adapter

# Build stage: dev dependencies are needed only to compile TypeScript.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime stage: production dependencies, compiled output and the SQL
# migrations, run as the unprivileged node user.
FROM node:22-alpine
COPY --from=lambda-adapter /lambda-adapter /opt/extensions/lambda-adapter
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV AWS_LWA_PORT=3000
ENV AWS_LWA_READINESS_CHECK_PATH=/health

# Trust standard Mozilla CAs and the AWS RDS global CA bundle so Postgres SSL
# connections (RDS / managed PG) succeed with rejectUnauthorized: true.
# Supabase projects using Supabase Root 2021 CA can additionally pass DB_SSL_CA.
RUN apk add --no-cache ca-certificates \
  && wget -qO /etc/ssl/certs/aws-rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem \
  && grep -q "BEGIN CERTIFICATE" /etc/ssl/certs/aws-rds-global-bundle.pem \
  && chmod 0644 /etc/ssl/certs/aws-rds-global-bundle.pem
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/aws-rds-global-bundle.pem

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
USER node

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

EXPOSE 3000

# Migrations run in-process inside dist/index.js before listen (unless
# RUN_MIGRATIONS_ON_START=false), eliminating a separate node boot and second
# DB TLS handshake on every Lambda cold start. Direct exec keeps node as PID 1.
CMD ["node", "dist/index.js"]
