ARG BASE_IMAGE
FROM ${BASE_IMAGE}
ARG BASE_IMAGE
ARG LIBREOFFICE_VERSION=4:25.2.3-2+deb13u8
ARG DEFUSEDXML_VERSION=0.7.1-3
USER root
ENV LC_ALL=C TZ=UTC
RUN printf '%s\n' "$BASE_IMAGE" | grep -Eq '^clamav/clamav:1\.4\.6-debian13-slim@sha256:[0-9a-f]{64}$' \
    && test "$(. /etc/os-release; printf '%s' "$VERSION_CODENAME")" = trixie \
    && apt-get update \
    && apt-get install -y --no-install-recommends libreoffice-writer-nogui="$LIBREOFFICE_VERSION" python3-defusedxml="$DEFUSEDXML_VERSION" python3-minimal qpdf ca-certificates fonts-dejavu-core fonts-liberation \
    && clamscan --version | grep -Eq '^ClamAV 1\.4\.6/' \
    && freshclam --stdout \
    && chmod -R a+rX /var/lib/clamav \
    && mkdir -p /input /work /usr/local/share/sgtca \
    && dpkg-query -W -f='${Package}\t${Version}\t${Architecture}\n' > /usr/local/share/sgtca/packages.tsv \
    && rm -rf /var/lib/apt/lists/*
COPY converter.py /usr/local/bin/converter.py
COPY converter-info.py /usr/local/bin/sgtca-converter-info
RUN chmod 0555 /usr/local/bin/converter.py /usr/local/bin/sgtca-converter-info \
    && ln -s /usr/local/bin/converter.py /usr/local/bin/sgtca-document-convert \
    && libreoffice --version && qpdf --version && clamscan --version \
    && /usr/local/bin/sgtca-converter-info > /usr/local/share/sgtca/converter-build.json \
    && sha256sum /usr/local/bin/converter.py /usr/local/bin/sgtca-converter-info > /usr/local/share/sgtca/programs.sha256 \
    && rmdir /tmp && ln -s /work /tmp
USER 65532:65532
WORKDIR /work
HEALTHCHECK NONE
ENTRYPOINT ["/usr/local/bin/sgtca-document-convert"]
