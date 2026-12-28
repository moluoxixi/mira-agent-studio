FROM opensandbox/execd@sha256:6cf7dba2f21f0b536e100563d841ac58a9f31c2b0a081b7ac76796a24d6f47e2 AS lifecycle
FROM python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
WORKDIR /opt/mira
COPY requirements.txt ./
RUN python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: --require-hashes -r requirements.txt
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/dev/shm/mira TMPDIR=/dev/shm
# Preinstall the trusted runtime at build time so the whole rootfs can be read-only.
COPY --from=lifecycle /execd /bootstrap.sh /opt/opensandbox/
COPY --from=lifecycle /opt/opensandbox/ /opt/opensandbox/
LABEL io.mira.worker="mira-0.4.0-execd-1.1.0"
COPY --chmod=0555 codex /usr/local/bin/codex
COPY --chmod=0444 cordis.patch.yml worker.py engines.py example_engine.py ./
USER 65532:65532
CMD ["python", "-IBu", "/opt/mira/worker.py"]
