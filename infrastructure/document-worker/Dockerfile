# Worker de documentos — implantação de TESTE (opção B, aprovada em 11/11/2026).
# Um único contêiner de vida longa: Node + ClamAV + qpdf. Sem socket do Docker, sem DOCX.
# As assinaturas NÃO são embutidas: vêm do volume do sgtca-freshclam, montado somente leitura em /var/lib/clamav.
# O worker recusa qualquer varredura com assinaturas de mais de 24 h (regra inegociável).
# Construção: só pelo wrapper root /usr/local/sbin/sgtca-build-worker, com contexto = raiz da release
# e este Dockerfile (o .dockerignore ao lado restringe o contexto a uma lista explícita).
ARG NODE_IMAGE=node:24-trixie-slim
ARG CLAMAV_IMAGE
FROM ${NODE_IMAGE} AS deps
ENV LC_ALL=C TZ=UTC CI=true
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN corepack enable \
    && corepack prepare pnpm@11.19.0 --activate \
    && pnpm install --prod --frozen-lockfile --ignore-scripts \
    && node --version > /build/node-version

FROM ${CLAMAV_IMAGE}
ARG CLAMAV_IMAGE
USER root
ENV LC_ALL=C TZ=UTC NODE_ENV=production
RUN printf '%s\n' "$CLAMAV_IMAGE" | grep -Eq '^clamav/clamav:1\.4\.6-debian13-slim@sha256:[0-9a-f]{64}$' \
    && apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates qpdf python3-minimal libstdc++6 util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && clamscan --version | grep -Eq '^ClamAV 1\.4\.6(/|$)' \
    && test -x /usr/bin/prlimit && test -x /usr/bin/clamscan && test -x /usr/bin/qpdf && test -x /usr/bin/python3 \
    && rm -rf /var/lib/clamav/* \
    && install -d -o 65532 -g 65532 -m 0700 /work
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
COPY infrastructure/document-inspection/inspector-info.py /usr/local/bin/sgtca-inspector-info
WORKDIR /app
COPY --from=deps /build/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# F4-B: extrator de texto (pdfjs-dist, dependência que já vem em node_modules); nenhum pacote de sistema novo.
COPY scripts/process-document.cjs scripts/document-worker-loop.cjs scripts/extract-pdf-text.mjs ./scripts/
RUN chmod 0555 /usr/local/bin/sgtca-inspector-info \
    && chmod -R a-w,a+rX /app \
    && node --version | grep -Eq '^v24\.'
USER 65532:65532
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/node", "/app/scripts/document-worker-loop.cjs"]
