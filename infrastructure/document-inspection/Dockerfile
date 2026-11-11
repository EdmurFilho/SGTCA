# Construção manual em contexto dedicado, sem arquivos da aplicação ou segredos.
# BASE_IMAGE deve ser a imagem oficial ClamAV corrigida e fixada por digest.
ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG BASE_IMAGE
USER root
ENV LC_ALL=C TZ=UTC
RUN printf '%s\n' "$BASE_IMAGE" | grep -Eq '^clamav/clamav:1\.4\.6-debian13-slim@sha256:[0-9a-f]{64}$' \
    && apt-get update \
    && apt-get install --no-install-recommends -y ca-certificates qpdf python3-minimal \
    && rm -rf /var/lib/apt/lists/* \
    && clamscan --version | grep -Eq '^ClamAV 1\.4\.6(/|$)' \
    && freshclam --stdout \
    && mkdir -p /input \
    && chmod -R a+rX /var/lib/clamav
COPY inspector-info.py /usr/local/bin/sgtca-inspector-info
RUN chmod 0555 /usr/local/bin/sgtca-inspector-info \
    && /usr/local/bin/sgtca-inspector-info > /usr/local/share/sgtca-inspector-build.json
USER 65532:65532
WORKDIR /tmp
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/sgtca-inspector-info"]
