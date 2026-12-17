# Same Python base as the other actors.
FROM apify/actor-python:3.14 AS base

# LightGBM needs the OpenMP runtime. The base image builds as root.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libgomp1 \
 && rm -rf /var/lib/apt/lists/*

COPY --chown=myuser:myuser requirements.txt ./
RUN python --version \
 && pip install -r requirements.txt \
 && pip freeze

# Local development, tests and the backtest (docker compose service "dev"). Source is bind-mounted.
FROM base AS dev
COPY --chown=myuser:myuser requirements-dev.txt ./
RUN pip install -r requirements-dev.txt
