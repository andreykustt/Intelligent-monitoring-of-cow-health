FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
WORKDIR /app
COPY services/ml-service/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY services/ml-service/app.py .
COPY services/ml-service/deployed/iforest-v1.joblib deployed/
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home app
USER app
ENV MODEL_ARTIFACT=deployed/iforest-v1.joblib PYTHONDONTWRITEBYTECODE=1
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8000/health/ready')"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
