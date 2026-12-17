# Apify's Python base image, as in Apify's own python-start template.
FROM apify/actor-python:3.14

# Install dependencies first, so source-only changes rebuild quickly.
COPY --chown=myuser:myuser requirements.txt ./
RUN python --version \
 && pip install -r requirements.txt \
 && pip freeze

COPY --chown=myuser:myuser . ./

# Fail the build early if the code does not compile.
RUN python -m compileall -q pitwall_laps/

CMD ["python", "-m", "pitwall_laps"]
