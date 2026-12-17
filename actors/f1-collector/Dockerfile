# Apify's Python base image, as in actors/openf1-laps.
FROM apify/actor-python:3.14 AS base

# Install dependencies first, so source-only changes rebuild quickly.
COPY --chown=myuser:myuser requirements.txt ./
RUN python --version \
 && pip install -r requirements.txt \
 && pip freeze

# Local development and tests (docker compose service "dev"). Source is bind-mounted.
FROM base AS dev
COPY --chown=myuser:myuser requirements-dev.txt ./
RUN pip install -r requirements-dev.txt

# The image Apify builds: the last stage.
FROM base
COPY --chown=myuser:myuser . ./

# Fail the build early if the code does not compile.
RUN python -m compileall -q pitwall_collect/

CMD ["python", "-m", "pitwall_collect"]
